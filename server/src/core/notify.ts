import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { Db } from './db.js';

/** Tells a user about a change to their account: on their dashboard, and by e-mail if SMTP is set. */
@Injectable()
export class Notify {
  private readonly log = new Logger('Notify');
  private readonly mail = config.SMTP_URL ? nodemailer.createTransport(config.SMTP_URL) : null;
  constructor(private readonly db: Db) {}

  async user(user: { id: string; email: string | null }, message: string) {
    await this.db.notification.create({ data: { userId: user.id, message } });
    if (this.mail && user.email) {
      this.mail.sendMail({ from: config.MAIL_FROM, to: user.email, subject: 'Your account was changed', text: `${message}\n\nIf you did not expect this, contact IT security.` }).catch((e: Error) => this.log.error(`E-mail failed: ${e.message}`));
    }
  }
}
