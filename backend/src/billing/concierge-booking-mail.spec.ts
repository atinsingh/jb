import * as nodemailer from 'nodemailer';
import { sendConciergeSessionNotice } from './concierge-booking-mail';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

describe('Concierge session email', () => {
  it('escapes the join link and keeps the subject on one line', async () => {
    const sendMail = jest.fn(async (_mail: { html: string; subject: string }) => ({}));
    (nodemailer.createTransport as jest.Mock).mockReturnValue({ sendMail });
    process.env.SMTP_USER = 'mailer@jobocate.test';
    process.env.SMTP_PASSWORD = 'secret';
    await sendConciergeSessionNotice('student@example.com', {
      audience: 'candidate',
      kind: 'scheduled',
      when: 'Jan 11, 2027, 9:00 a.m. (America/Toronto)',
      otherName: 'Coach\r\nBcc: evil@example.com',
      joinUrl: 'https://jobocate.test/app/concierge?join=1" onclick="alert(1)',
    });
    const mail = sendMail.mock.calls[0][0];
    expect(mail.html).toContain('href="https://jobocate.test/app/concierge?join=1&quot; onclick=&quot;alert(1)"');
    expect(mail.html).not.toContain('onclick="alert(1)"');
    expect(mail.subject).toBe('Booked: Jan 11, 2027, 9:00 a.m. (America/Toronto) with Coach Bcc: evil@example.com');
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });
});
