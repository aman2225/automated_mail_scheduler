import nodemailer from 'nodemailer';
import { config } from '../config';
import pool from '../db/client';
import { randomUUID } from 'crypto';



let transporter: nodemailer.Transporter | null = null;


export async function initializeEmailService(): Promise<void> {
  try {
    if (config.smtp.host && config.smtp.user && config.smtp.pass) {
      console.log('Initializing Real SMTP Service with host:', config.smtp.host);
      transporter = nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        auth: {
          user: config.smtp.user,
          pass: config.smtp.pass,
        },
      });
    } else {
      console.log('Initializing Ethereal Mock SMTP Service...');
      const testAccount = await nodemailer.createTestAccount();
      transporter = nodemailer.createTransport({
        host: 'smtp.ethereal.email',
        port: 587,
        secure: false,
        auth: {
          user: testAccount.user,
          pass: testAccount.pass,
        },
      });
      console.log('Ethereal Email Test Account Created:');
      console.log('User:', testAccount.user);
      console.log('Pass:', testAccount.pass);
      console.log('Note: Save these credentials to view emails in Ethereal inbox');
    }
    
    await transporter.verify();
    console.log('Email service initialized successfully');
  } catch (error) {
    console.error('Failed to initialize email service:', error);
    throw error;
  }
}

/**
 * Retrieves or creates a sender SMTP account from the database
 * 
 * We store sender accounts in the DB to support multiple senders.
 * For this demo, we use Ethereal (test SMTP), but in production
 * this would manage real SMTP credentials for different clients.
 * 
 * First active sender is used; if none exist, we create an Ethereal account.
 */
async function getSenderAccount(): Promise<{
  email: string;
  password: string;
}> {
 
  const [senders] = await pool.execute<Array<{
    id: string;
    email: string;
    password: string;
    smtpHost: string;
    smtpPort: number;
    isActive: boolean;
  }>>(
    'SELECT * FROM SenderAccount WHERE isActive = ? LIMIT 1',
    [true]
  );

  if (senders.length > 0) {
    return {
      email: senders[0].email,
      password: senders[0].password,
    };
  }


  const testAccount = await nodemailer.createTestAccount();
  const id = randomUUID();
  
  await pool.execute(
    'INSERT INTO SenderAccount (id, email, password, smtpHost, smtpPort, isActive) VALUES (?, ?, ?, ?, ?, ?)',
    [id, testAccount.user, testAccount.pass, 'smtp.ethereal.email', 587, true]
  );

  return {
    email: testAccount.user,
    password: testAccount.pass,
  };
}


export async function sendEmail(
  to: string,
  subject: string,
  body: string,
  userId?: string
): Promise<{ messageId: string; previewUrl?: string }> {
  if (!transporter) {
    throw new Error('Email service not initialized');
  }

  let activeTransporter = transporter;
  let fromAddress = config.smtp.user || 'demo@reachinbox.local';
  let fromName = config.smtp.user ? 'Mail Scheduler' : 'ReachInbox Demo';
  let isOAuth2 = false;

  if (userId) {
    const [users] = await pool.execute<Array<{ email: string; refreshToken: string | null }>>(
      'SELECT email, refreshToken FROM `User` WHERE id = ?',
      [userId]
    );

    if (users.length > 0 && users[0].refreshToken) {
      console.log(`Sending email using OAuth2 on behalf of user: ${users[0].email}`);
      activeTransporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
          type: 'OAuth2',
          user: users[0].email,
          clientId: config.google.clientId,
          clientSecret: config.google.clientSecret,
          refreshToken: users[0].refreshToken,
        },
      });
      fromAddress = users[0].email;
      fromName = users[0].email.split('@')[0];
      isOAuth2 = true;
    }
  }

  const info = await activeTransporter.sendMail({
    from: `"${fromName}" <${fromAddress}>`,
    to,
    subject,
    html: body,
    text: body.replace(/<[^>]*>/g, ''),
  });

  const previewUrl = (config.smtp.user || isOAuth2) ? undefined : nodemailer.getTestMessageUrl(info);

  console.log('Message ID:', info.messageId);
  if (previewUrl) {
    console.log('Preview URL:', previewUrl);
  }

  return {
    messageId: info.messageId,
    previewUrl: previewUrl || undefined,
  };
}