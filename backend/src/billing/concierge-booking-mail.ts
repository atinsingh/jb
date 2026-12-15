import { Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';

const logger = new Logger('ConciergeBookingMail');
const text = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\r\n]+/g, ' ');
const attr = (value: string) =>
  text(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

export async function sendConciergeSessionNotice(
  to: string,
  details: {
    audience: 'candidate' | 'concierge';
    kind: 'scheduled' | 'rescheduled' | 'canceled' | 'missed';
    when: string;
    otherName: string;
    joinUrl?: string;
  },
): Promise<boolean> {
  const subject = oneLine(
    `${details.kind === 'scheduled' ? 'Booked' : details.kind === 'rescheduled' ? 'Rescheduled' : details.kind === 'canceled' ? 'Canceled' : 'Missed'}: ${details.when} with ${details.otherName}`,
  );
  const joinLine = details.joinUrl
    ? `<p><a href="${attr(details.joinUrl)}">Open the session in Jobocate</a></p><p>The call opens 10 minutes before the start.</p>`
    : '';
  const body =
    details.kind === 'missed'
      ? `<p>${text(details.otherName)} reported that the session at ${text(details.when)} did not happen. The payment was returned.</p>`
      : details.kind === 'canceled'
        ? `<p>The session at ${text(details.when)} with ${text(details.otherName)} was canceled. The payment was returned.</p>`
        : `<p>The session with ${text(details.otherName)} ${details.kind === 'scheduled' ? 'is booked for' : 'has moved to'} ${text(details.when)}.</p>${joinLine}`;
  return sendHtml(to, subject, body);
}

export async function sendConciergePayoutNotice(
  to: string,
  details: { totalCents: number; monthLabel: string },
): Promise<boolean> {
  const total = (details.totalCents / 100).toFixed(2);
  return sendHtml(
    to,
    oneLine(`Concierge payout for ${details.monthLabel}`),
    `<p>Jobocate sent you CA$${text(total)} for sessions earned before ${text(details.monthLabel)}.</p>`,
  );
}

async function sendHtml(to: string, subject: string, body: string) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASSWORD) {
    logger.warn(
      `Concierge booking email skipped for ${to}: SMTP is not configured`,
    );
    return false;
  }
  const from = process.env.SMTP_FROM
    ? process.env.SMTP_FROM.includes('<')
      ? process.env.SMTP_FROM
      : `"Jobocate" <${process.env.SMTP_FROM}>`
    : `"Jobocate" <${process.env.SMTP_USER}>`;
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
  });
  await transporter.sendMail({
    from,
    to,
    subject,
    html: `<div style="max-width:640px;margin:0 auto;">${body}</div>`,
  });
  logger.log(`Concierge booking email sent to ${to}`);
  return true;
}
