import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { analyzeTurn } from './src/groq-agent.js';
import {
  applyUpdates,
  createSessionState,
  isFutureIsoDate,
  missingFields,
  nextQuestion,
  normalizePhone
} from './src/booking-state.js';
import { postSessionToCrm } from './src/crm-client.js';

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

const server = http.createServer(app);
const sessions = new Map();

function publicBaseUrl(req) {
  const configured = process.env.PUBLIC_BASE_URL;
  if (configured) return configured.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${req.headers.host}`;
}

function wsBaseUrl(req) {
  return publicBaseUrl(req).replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
}

function sendText(ws, token, { last = true, interruptible = true, preemptible = true } = {}) {
  if (ws.readyState !== 1) return;
  ws.send(JSON.stringify({ type: 'text', token: String(token || ''), last, interruptible, preemptible }));
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function validateTwilioWsSignature(req) {
  const token = process.env.TWILIO_AUTH_TOKEN || '';
  if (!token || process.env.ALLOW_INSECURE_WS === '1') return true;

  const signature = req.headers['x-twilio-signature'];
  if (!signature || Array.isArray(signature)) return false;

  const configured = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
  if (!configured) return false;

  const url = configured.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:') + (req.url || '/ws');
  const expected = crypto.createHmac('sha1', token).update(url).digest('base64');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'alions-leadgen-conversationrelay', time: new Date().toISOString() });
});

app.all('/twiml', (req, res) => {
  let relayUrl = `${wsBaseUrl(req)}/ws`;
  if (process.env.VOICE_SERVER_SECRET) {
    relayUrl += `?secret=${encodeURIComponent(process.env.VOICE_SERVER_SECRET)}`;
  }

  const greeting = escapeXml(
    process.env.WELCOME_GREETING ||
      'Hi, thanks for calling. This is Sarah with the real estate team. How can I help today?'
  );

  res.type('text/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${escapeXml(publicBaseUrl(req))}/conversation-complete">
    <ConversationRelay url="${escapeXml(relayUrl)}" welcomeGreeting="${greeting}" welcomeGreetingInterruptible="speech" language="en-US" ttsProvider="Google" transcriptionProvider="Deepgram" interruptible="speech" reportInputDuringAgentSpeech="speech" />
  </Connect>
</Response>`
  );
});

app.all('/conversation-complete', (req, res) => {
  console.log('[twilio] conversation complete', { body: req.body, query: req.query });
  res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
  if (process.env.VOICE_SERVER_SECRET && url.searchParams.get('secret') !== process.env.VOICE_SERVER_SECRET) {
    ws.close(1008, 'Unauthorized');
    return;
  }

  if (!validateTwilioWsSignature(req)) {
    ws.close(1008, 'Invalid Twilio signature');
    return;
  }

  const session = createSessionState();
  let sessionKey = `pending-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  sessions.set(sessionKey, session);

  ws.on('message', async (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (error) {
      console.error('[ws] invalid json', error);
      return;
    }

    try {
      if (message.type === 'setup') {
        session.sessionId = message.sessionId || '';
        session.callSid = message.callSid || message.customParameters?.callSid || '';
        session.from = normalizePhone(message.from || message.customParameters?.from || '');
        session.to = normalizePhone(message.to || message.customParameters?.to || '');
        if (session.callSid && session.callSid !== sessionKey) {
          sessions.delete(sessionKey);
          sessionKey = session.callSid;
          sessions.set(sessionKey, session);
        }
        console.log('[setup]', { callSid: session.callSid, from: session.from, to: session.to });
        return;
      }

      if (message.type === 'prompt') {
        if (message.last === false) return;
        const userText = String(message.voicePrompt || '').trim();
        if (!userText) return;
        await handleCallerPrompt(ws, session, userText);
        return;
      }

      if (message.type === 'dtmf') {
        session.transcript.push({ role: 'Caller', text: `Pressed ${message.digit}` });
        return;
      }

      if (message.type === 'interrupt') {
        session.transcript.push({ role: 'system', text: `Caller interrupted: ${message.utteranceUntilInterrupt || ''}` });
        return;
      }

      if (message.type === 'error') {
        console.error('[twilio conversationrelay error]', message);
      }
    } catch (error) {
      console.error('[handler error]', error);
      sendText(ws, 'I had a brief system issue. Could you repeat that?', { last: true });
    }
  });

  ws.on('close', async () => {
    console.log('[ws closed]', { callSid: session.callSid, posted: session.posted });
    sessions.delete(sessionKey);

    if (!session.posted && session.transcript.some((turn) => turn.role === 'Caller')) {
      try {
        await postSessionToCrm(session, { booked: false });
        session.posted = true;
      } catch (error) {
        console.error('[crm partial post failed]', error);
      }
    }
  });
});

async function handleCallerPrompt(ws, session, userText) {
  session.transcript.push({ role: 'Caller', text: userText });

  let analysis;
  try {
    analysis = await analyzeTurn({ session, userText });
  } catch (error) {
    console.error('[groq error]', error);
    analysis = { reply: '', updates: {} };
  }

  applyUpdates(session.state, analysis.updates || {});

  if (!isFutureIsoDate(session.state.preferredDateTime)) {
    session.state.preferredDateTime = '';
  }

  const missing = missingFields(session);
  if (missing.length > 0) {
    const reply = analysis.reply || nextQuestion(session);
    session.transcript.push({ role: 'Assistant', text: reply });
    sendText(ws, reply, { last: true, interruptible: true });
    return;
  }

  if (!session.posted) {
    try {
      const crmResult = await postSessionToCrm(session, { booked: true });
      session.posted = true;
      const timeText = humanTime(session.state.preferredDateTime);
      const reply = `Perfect. You're all set for ${timeText}. We'll see you then.`;
      session.transcript.push({ role: 'Assistant', text: reply });
      console.log('[crm booked]', crmResult);
      sendText(ws, reply, { last: true, interruptible: false });
      return;
    } catch (error) {
      console.error('[crm booking failed]', error);
      const reply = "I'm having a brief sync issue. Ali's team will confirm shortly.";
      session.transcript.push({ role: 'Assistant', text: reply });
      sendText(ws, reply, { last: true, interruptible: false });
      return;
    }
  }

  const reply = 'Anything else I can help with today?';
  session.transcript.push({ role: 'Assistant', text: reply });
  sendText(ws, reply, { last: true, interruptible: true });
}

function humanTime(value) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: process.env.TIMEZONE || 'America/Toronto',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }).format(new Date(value));
  } catch (_) {
    return 'that time';
  }
}

const port = Number(process.env.PORT || 3000);
server.listen(port, () => {
  console.log(`ConversationRelay voice server listening on ${port}`);
});
