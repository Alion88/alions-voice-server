# Alions LeadGen Twilio ConversationRelay Voice Server

This Node service is the live voice layer for Option B:

```text
Twilio inbound call
-> Twilio ConversationRelay
-> this Node WebSocket server
-> Groq Llama 4 Scout
-> HostPapa CRM webhook
-> client portal leads/calls/appointments
```

HostPapa remains the CRM, dashboard, database, billing, and client portal. This server only handles the live voice conversation.

## Required environment variables

Copy `.env.example` to `.env` and fill in:

```text
PUBLIC_BASE_URL=https://voice.yourdomain.com
PORT=3000
VOICE_SERVER_SECRET=long_random_secret
GROQ_API_KEY=gsk_...
GROQ_MODEL=meta-llama/llama-4-scout-17b-16e-instruct
CRM_BOOKING_WEBHOOK=https://ai.alions.ca/webhooks/twilio-voice-ai.php
CRM_WEBHOOK_SECRET=same_value_as_config_security_webhook_secret
TIMEZONE=America/Toronto
DEFAULT_APPOINTMENT_TYPE=Showing
```

## Local test

```bash
npm install
npm run check
npm start
```

Open:

```text
http://localhost:3000/health
```

## Production host

Deploy this folder to a host that supports Node.js and WebSockets, such as Render, Railway, Fly.io, a VPS, or another always-on Node environment.

The public URL must support HTTPS. Twilio ConversationRelay requires the WebSocket URL to begin with `wss://`.

## Twilio webhook target

Do not point Twilio directly to this Node server unless you want to use the `/twiml` fallback route.

Recommended setup:

```text
Twilio number Voice webhook:
https://ai.alions.ca/twilio/inbound.php
```

That HostPapa PHP endpoint returns TwiML that connects the call to this Node server.
