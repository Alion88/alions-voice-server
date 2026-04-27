import { inferIntent } from './booking-state.js';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

function safeJsonParse(text) {
  if (!text) return null;
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch (_) {
      return null;
    }
  }
}

export async function analyzeTurn({ session, userText }) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return fallbackAnalysis(session, userText);
  }

  const now = new Date();
  const timezone = process.env.TIMEZONE || 'America/Toronto';
  const currentDateTime = now.toLocaleString('en-CA', { timeZone: timezone, hour12: false });

  const system = `You are Sarah, a real estate AI receptionist for Ali's real estate team in Oshawa.
Return JSON only. No markdown.
Current timezone: ${timezone}.
Current local date/time: ${currentDateTime}.
Goal: collect accurate booking details and keep responses short.

Required fields:
- firstName
- lastName
- leadPhone in E.164 format, usually +1 followed by 10 digits
- propertyAddress or property description
- preferredDateTime as a valid future ISO 8601 datetime

Rules:
- Never invent a past date.
- Never use an old year.
- If date/time is ambiguous, leave preferredDateTime empty and ask for clarification.
- If only one name is given, keep it as firstName and ask for lastName.
- appointmentType must be Showing, Listing Consultation, or General Inquiry.
- intent must be buyer, seller, investor, or unknown.
- reply must be under 14 words and ask only one question unless all fields are complete.
- Keep caller-facing wording professional and concise.

Output schema:
{
  "reply": "short assistant response",
  "updates": {
    "firstName": "",
    "lastName": "",
    "leadPhone": "",
    "appointmentType": "Showing|Listing Consultation|General Inquiry",
    "propertyAddress": "",
    "preferredDateTime": "",
    "budget": "",
    "intent": "buyer|seller|investor|unknown",
    "leadScore": 1
  }
}`;

  const user = {
    existingState: session.state,
    latestCallerMessage: userText,
    transcript: session.transcript.slice(-12)
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(process.env.GROQ_TIMEOUT_MS || 7000));

  let response;
  try {
    response = await fetch(GROQ_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct',
        temperature: 0.1,
        max_tokens: 450,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(user) }
        ]
      })
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`Groq request failed: ${response.status} ${errorText}`);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content || '';
  const parsed = safeJsonParse(content);
  if (!parsed || typeof parsed !== 'object') {
    return fallbackAnalysis(session, userText);
  }

  const updates = parsed.updates && typeof parsed.updates === 'object' ? parsed.updates : {};
  if (!updates.intent) {
    updates.intent = inferIntent(`${userText} ${session.state.propertyAddress}`);
  }

  return {
    reply: typeof parsed.reply === 'string' ? parsed.reply.trim() : '',
    updates
  };
}

function fallbackAnalysis(session, userText) {
  const updates = {};
  const text = String(userText || '');
  const lower = text.toLowerCase();

  const phoneMatch = text.match(/(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/);
  if (phoneMatch) updates.leadPhone = phoneMatch[0];

  const nameMatch = text.match(/(?:my name is|this is|i am|i'm)\s+([a-zA-Z]+)(?:\s+([a-zA-Z]+))?/i);
  if (nameMatch) {
    if (nameMatch[1]) updates.firstName = nameMatch[1];
    if (nameMatch[2]) updates.lastName = nameMatch[2];
  }

  if (lower.includes('duplex') || lower.includes('investment') || lower.includes('property')) {
    updates.propertyAddress = text;
    updates.intent = lower.includes('duplex') || lower.includes('investment') ? 'investor' : inferIntent(text);
    updates.leadScore = lower.includes('duplex') || lower.includes('investment') ? 8 : 6;
  } else {
    updates.intent = inferIntent(text);
  }

  const dateTimeMatch = text.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)/);
  if (dateTimeMatch) {
    updates.preferredDateTime = dateTimeMatch[1];
  }

  return { reply: '', updates };
}
