export function createSessionState() {
  return {
    callSid: '',
    sessionId: '',
    from: '',
    to: '',
    startedAt: Date.now(),
    transcript: [],
    posted: false,
    state: {
      firstName: '',
      lastName: '',
      leadPhone: '',
      appointmentType: process.env.DEFAULT_APPOINTMENT_TYPE || 'Showing',
      propertyAddress: '',
      preferredDateTime: '',
      budget: '',
      intent: 'unknown',
      leadScore: 5
    }
  };
}

export function normalizePhone(value, fallback = '') {
  const raw = String(value || fallback || '').trim();
  if (!raw) return '';

  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (raw.startsWith('+')) return raw;
  return raw;
}

export function applyUpdates(state, updates = {}) {
  const fields = [
    'firstName',
    'lastName',
    'leadPhone',
    'appointmentType',
    'propertyAddress',
    'preferredDateTime',
    'budget',
    'intent',
    'leadScore'
  ];

  for (const field of fields) {
    if (updates[field] === undefined || updates[field] === null) continue;
    const value = typeof updates[field] === 'string' ? updates[field].trim() : updates[field];
    if (value === '') continue;
    state[field] = field === 'leadPhone' ? normalizePhone(value) : value;
  }

  if (!['buyer', 'seller', 'investor', 'unknown'].includes(String(state.intent))) {
    state.intent = inferIntent(`${state.propertyAddress} ${state.appointmentType}`);
  }

  const score = Number(state.leadScore);
  state.leadScore = Number.isFinite(score) ? Math.max(1, Math.min(10, Math.round(score))) : 5;
}

export function inferIntent(text) {
  const lower = String(text || '').toLowerCase();
  if (['investment', 'investor', 'duplex', 'triplex', 'fourplex', 'multi-unit', 'cap rate', 'cash flow', 'roi'].some((x) => lower.includes(x))) {
    return 'investor';
  }
  if (['sell', 'listing', 'list my', 'home value'].some((x) => lower.includes(x))) {
    return 'seller';
  }
  if (['buy', 'showing', 'viewing', 'see the property', 'purchase'].some((x) => lower.includes(x))) {
    return 'buyer';
  }
  return 'unknown';
}

export function isFutureIsoDate(value) {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  return date.getTime() > Date.now() + 5 * 60 * 1000;
}

export function missingFields(session) {
  const s = session.state;
  const missing = [];
  if (!s.firstName) missing.push('firstName');
  if (!s.lastName) missing.push('lastName');
  if (!s.leadPhone) missing.push('leadPhone');
  if (!s.propertyAddress) missing.push('propertyAddress');
  if (!isFutureIsoDate(s.preferredDateTime)) missing.push('preferredDateTime');
  return missing;
}

export function nextQuestion(session) {
  const missing = missingFields(session);
  const first = missing[0];

  switch (first) {
    case 'firstName':
      return 'What is your first name?';
    case 'lastName':
      return `Thanks. What is your last name${session.state.firstName ? `, ${session.state.firstName}` : ''}?`;
    case 'leadPhone':
      return 'What phone number should we use?';
    case 'propertyAddress':
      return 'Which property are you interested in?';
    case 'preferredDateTime':
      return 'What future date and time works for you?';
    default:
      return 'How can I help?';
  }
}

export function sessionTranscript(session) {
  return session.transcript.map((turn) => `${turn.role}: ${turn.text}`).join('\n');
}

export function buildSummary(session, booked) {
  const s = session.state;
  const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || 'Caller';
  if (booked) {
    return `${name} requested ${s.appointmentType || 'an appointment'} for ${s.propertyAddress || 'a property'} at ${s.preferredDateTime}.`;
  }
  return `${name} contacted the assistant. Booking was not completed during the call.`;
}
