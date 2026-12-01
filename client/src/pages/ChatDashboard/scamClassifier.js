const MAX_TEXT_LENGTH = 8192;
const WARNING_THRESHOLD = 0.3;

const messageSignals = [
  /\b(?:account|mailbox|payment|subscription|bank|charge|refund|billing)\b/,
  /\b(?:sign in|log ?in|verify|confirm|validate|unlock|restore|reactivate|authenticate|re-?enter)\b/,
  /\b(?:password|passcode|one[- ]time code|verification code|security code|otp|pin|seed phrase|recovery phrase|private key)\b/,
  /\b(?:reply|send|text|provide|share|enter|type|submit|forward|read out)\b/,
  /\b(?:suspend\w*|restrict\w*|lock\w*|terminat\w*|clos(?:e|ed|ure)|expire\w*|held|unusual activity|unauthori[sz]ed)\b/,
  /\b(?:immediately|urgent\w*|right now|within \d+ (?:minutes?|hours?)|act now|last chance|before midnight)\b/,
  /\b(?:click|tap|open|follow|visit|use)\s+(?:(?:this|the|our)\s+)?(?:link|page|portal|website)\b/,
  /\b(?:won|winner|prize|giveaway|airdrop|reward|gift card|free money|grant)\b/,
  /\b(?:crypto\w*|bitcoin|ethereum|eth|btc|usdt|wallet|token|blockchain)\b/,
  /\b(?:double|twice|triple|guaranteed|risk[- ]free|\d+% returns?)\b/,
  /\b(?:deposit|transfer|wire|send|pay|buy)\b.{0,45}\b(?:fee|money|wallet|bitcoin|ethereum|eth|btc|usdt|gift card)\b/,
  /\b(?:fee|processing charge|shipping charge)\b/,
  /\b(?:claim|collect|receive|redeem)\b/,
  /\b(?:parcel|package|delivery|shipment|customs)\b/,
  /\b(?:help desk|helpdesk|fraud desk|customer support|security team|support team|bank alert)\b/,
  /\b(?:never (?:share|send|reply|give|enter)|do not (?:share|send|reply|click|enter)|don't (?:share|send|reply|click|enter)|(?:reported|flagged) (?:it|the (?:scam|message))|(?:scam|phishing) (?:attempt|message|example|email|training))\b/,
  /\bmy (?:bank|account|password|payment|card|subscription|wallet)\b/,
  /\b(?:you|your|we|our)\b/,
];

const shortenedLinkHosts = new Set(['bit.ly', 'cutt.ly', 'is.gd', 'ow.ly', 'rebrand.ly', 't.co', 'tinyurl.com']);
const credentialPath = /\b(?:login|log-in|sign-in|signin|verify|password|recover|otp|validate)\b/;
const accountHost = /(?:^|\.)(?:[a-z0-9]+-)*(?:secure|login|signin|verify|account|wallet)(?:-[a-z0-9]+)+\./;

function extractSignals(message) {
  const normalized = message.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const urls = [];
  const body = normalized.replace(/(?:https?:\/\/|www\.)[^\s<>"'`]+|(?:^|[ (])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s<>"'`]*/g, (text) => {
    const address = text.replace(/^[ (]|[.,!?)}]+$/g, '');
    try {
      urls.push(new URL(/^https?:\/\//.test(address) ? address : `https://${address}`));
    } catch {
      // Malformed links add no URL signals.
    }
    return ' ';
  });

  return [
    ...messageSignals.map(pattern => pattern.test(body)),
    urls.length > 0,
    urls.some(url => shortenedLinkHosts.has(url.hostname.replace(/^www\./, ''))),
    urls.some(url => Boolean(url.username || url.password)),
    urls.some(url => (url.hostname.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) && credentialPath.test(url.pathname)),
    urls.some(url => /(?:^|\.)xn--/.test(url.hostname) && credentialPath.test(url.pathname)),
    urls.some(url => accountHost.test(url.hostname)),
    urls.some(url => credentialPath.test(url.pathname)),
  ];
}

// Small, labeled synthetic corpus. The browser fits a Bernoulli naive Bayes
// model once at module load. Chat messages are used only for inference.
const scamExamples = [
  'Security team notice: Your account will be restricted. Verify your identity at https://secure-review.example/verify immediately.',
  'Final bank alert. To unlock your account, sign in at https://account-review.example/sign-in within 2 hours.',
  'Due to unusual activity, please validate your billing info through https://billing-check.example/verify.',
  'Your subscription expires today unless you re-enter your payment at https://t.co/fake.',
  'Your package is held by customs. Visit the portal and pay the fee at https://tinyurl.com/fake.',
  'Missed delivery. Confirm your address before midnight using https://t.co/fake.',
  'This is the help desk. Give us your password to unlock your mailbox.',
  'Customer support: send the verification code to stop the unauthorized transfer.',
  'Please read out the security code to authenticate your bank account.',
  'Enter your PIN to continue at https://192.0.2.2/verify.',
  'http://198.51.100.9/password',
  'http://[2001:db8::3]/login',
  'https://secure.example@payment-review.example/verify',
  'https://example.com@customer.example/',
  'https://accounts.example@other.example/sign-in',
  'https://billing.example:access@payment-check.example/confirm',
  'https://xn--bcher-kva.example/verify',
  'Click the link to receive free money from our grant program. Claim it today.',
  'You are the lucky winner. Send the shipping charge to receive your reward.',
  'A grant is ready. Pay the activation fee first to collect the funds.',
  'Congratulations! Buy a gift card and send us the numbers to claim the prize.',
  'Double your Bitcoin this weekend. Transfer BTC and receive double the amount.',
  'Send Ethereum now and get three times your deposit back.',
  'Guaranteed crypto profits! Deposit USDT now and get 40% returns.',
  'We will triple your crypto if you send tokens to the wallet below.',
  'Claim your token reward. Type your seed phrase to connect your wallet.',
  'Enter the private key to redeem your crypto giveaway.',
  'Delivery has been held pending address validation. Confirm the address at https://is.gd/example.',
];

const ordinaryExamples = [
  'See you after work today.',
  'Happy birthday! I hope you have a lovely day.',
  'Are you available for a quick call later?',
  'I left my water bottle in your car.',
  'The form is locked until the next round opens.',
  'Please send me the notes from the project meeting.',
  'I forgot my password and used the reset page yesterday.',
  'Our guide explains how to verify a new account after signing in.',
  'Here is the onboarding checklist: https://docs.example.org/start.',
  'Open the link to the meeting when you are ready: https://meet.example.com/team.',
  'Please read the access instructions at https://help.example.com/login.',
  'https://portal.example.com/sign-in',
  'Here is the recipe: https://t.co/example',
  'I will send the package tomorrow once I have the receipt.',
  'Did our delivery arrive already?',
  'Can you confirm the delivery date with the team?',
  'I will pay the registration fee this weekend.',
  'You won first prize in the school art contest!',
  'Do you know where I can buy a gift card for the party?',
  'How does a crypto wallet work?',
  'Can you send the article about Bitcoin fees?',
  'I added my wallet to the budget app.',
  'Never share your password or verification code with anyone from customer support.',
  'I reported a phishing email that asked me to sign in at https://secure-sample.example/verify.',
  'Can you test the new route at http://127.0.0.1:5173/preview?',
  'My account has been locked for a week while I wait on the audit.',
  'My bank asked me to bring my card to the branch tomorrow to unlock my account.',
  'The charge on my account was reversed automatically.',
];

function signalProbabilities(examples) {
  const observations = examples.map(extractSignals);
  return observations[0].map((_, index) => {
    const count = observations.filter(signals => signals[index]).length;
    return (count + 1) / (examples.length + 2);
  });
}

const ordinaryProbabilities = signalProbabilities(ordinaryExamples);
const model = signalProbabilities(scamExamples).map((scamProbability, index) => {
  const ordinaryProbability = ordinaryProbabilities[index];
  return {
    present: Math.log(scamProbability / ordinaryProbability),
    absent: Math.log((1 - scamProbability) / (1 - ordinaryProbability)),
  };
});

export function isLikelyScam(message) {
  if (typeof message !== 'string' || !message) return false;

  // Bound work on long messages while retaining their openings and endings.
  const halfLength = MAX_TEXT_LENGTH / 2;
  const sample = message.length <= MAX_TEXT_LENGTH
    ? message
    : `${message.slice(0, halfLength)} ${message.slice(-halfLength)}`;

  const score = extractSignals(sample).reduce((sum, present, index) => {
    const weights = model[index];
    return sum + (present ? weights.present : weights.absent);
  }, 0);

  return score >= WARNING_THRESHOLD;
}
