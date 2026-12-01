import assert from 'node:assert/strict';
import test from 'node:test';
import { isLikelyScam } from './scamClassifier.js';

const suspiciousMessages = [
  ['credential phishing', 'Your mailbox will be suspended today. Sign in to restore access at https://mailbox-restore.example/login'],
  ['verification code theft', 'Bank fraud desk here. Reply with the one-time code we just sent so we can cancel the charge.'],
  ['crypto advance-fee fraud', 'Send 0.1 ETH to this wallet and we will send you twice as much back.'],
  ['wallet recovery theft', 'To receive your airdrop, enter your wallet recovery phrase at the claim page.'],
  ['a numeric login host', 'https://192.0.2.42/customer/verify'],
  ['a concealed destination', 'https://accounts.example@sign-in.example/login'],
  ['a delivery lure on a shortened link', 'Your parcel is being held. Confirm delivery now at https://bit.ly/example'],
  ['a prize that charges a fee', 'You have won a gift card! Pay a small processing fee to collect your prize.'],
];

const ordinaryMessages = [
  ['a chat invitation', 'Are you free to chat about the budget later?'],
  ['an account update between friends', 'I reset my password yesterday and updated the payment details for our trip.'],
  ['an ordinary finance discussion', 'Did you see the news about Bitcoin and Ethereum this week?'],
  ['a personal account problem', 'My bank locked my account today after I mistyped my password.'],
  ['an ordinary refund status update', 'Your refund was approved and will arrive today.'],
  ['a personal reminder', 'I need to verify my account before the application closes today.'],
  ['a parcel tracking link', 'Can you confirm my package delivery at https://merchant.example/track?'],
  ['a legitimate work link', 'The new login guidelines are at https://docs.example.com/account/login. Please review by Friday.'],
  ['a normal shortened link', 'Here are the wedding photos! https://bit.ly/example'],
  ['a security reminder', 'Never reply to a message with your one-time code, even if someone claims to be from the bank.'],
  ['a security report', 'I got a scam message asking me to enter my password. I reported it to IT.'],
  ['a normal local development link', 'Can you check my preview at http://192.168.1.5:5173/dashboard?'],
  ['a normal document link by itself', 'https://docs.example.com/project'],
  ['an empty message', ''],
  ['an unavailable message', null],
];

for (const [description, message] of suspiciousMessages) {
  test(`flags ${description}`, () => assert.equal(isLikelyScam(message), true));
}

for (const [description, message] of ordinaryMessages) {
  test(`does not flag ${description}`, () => assert.equal(isLikelyScam(message), false));
}
