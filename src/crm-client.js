import { buildSummary, inferIntent, sessionTranscript } from './booking-state.js';

export async function postSessionToCrm(session, { booked }) {
  const webhook = process.env.CRM_BOOKING_WEBHOOK;
  if (!webhook) {
    throw new Error('CRM_BOOKING_WEBHOOK is not configured.');
  }

  const s = session.state;
  const durationSeconds = Math.max(0, Math.round((Date.now() - session.startedAt) / 1000));
  const transcript = sessionTranscript(session);
  const intent = ['buyer', 'seller', 'investor', 'unknown'].includes(s.intent)
    ? s.intent
    : inferIntent(`${transcript} ${s.propertyAddress}`);

  const payload = {
    source: 'twilio_conversationrelay',
    call_id: session.callSid || `twilio-${Date.now()}`,
    assistant_phone_number: session.to,
    caller_phone_number: s.leadPhone || session.from,
    from: session.from,
    to: session.to,
    call_status: 'completed',
    duration_seconds: durationSeconds,
    transcript,
    summary: buildSummary(session, booked),
    intent,
    sentiment_score: 7,
    lead_score: Number.isFinite(Number(s.leadScore)) ? Number(s.leadScore) : (booked ? 8 : 5),
    first_name: s.firstName || '',
    last_name: s.lastName || '',
    lead_phone: s.leadPhone || session.from,
    appointment_type: s.appointmentType || 'Showing',
    property_address: s.propertyAddress || '',
    preferred_datetime: booked ? (s.preferredDateTime || '') : '',
    budget: s.budget || '',
    booked: Boolean(booked),
    twilio: {
      sessionId: session.sessionId,
      callSid: session.callSid,
      from: session.from,
      to: session.to
    }
  };

  const response = await fetch(webhook, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Webhook-Secret': process.env.CRM_WEBHOOK_SECRET || ''
    },
    body: JSON.stringify(payload)
  });

  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    json = { raw: text };
  }

  if (!response.ok || json?.ok === false) {
    throw new Error(`CRM webhook failed: ${response.status} ${text}`);
  }

  return json;
}
