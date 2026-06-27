import { Router, Request, Response } from 'express';
import { z } from 'zod';
import pool from '../db/client';
import { randomUUID } from 'crypto';
import { config } from '../config';

const router = Router();

const createUserSchema = z.object({
  code: z.string(),
});

/**
 * POST /api/users
 * Create or update a user from Google OAuth
 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const { code } = createUserSchema.parse(req.body);

    // Exchange authorization code for tokens
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        code,
        client_id: config.google.clientId,
        client_secret: config.google.clientSecret,
        redirect_uri: 'postmessage', // react-oauth/google uses postmessage for redirect_uri
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenResponse.ok) {
      const errorText = await tokenResponse.text();
      console.error('Failed to exchange code for tokens:', errorText);
      return res.status(400).json({
        success: false,
        error: 'Failed to exchange OAuth code',
      });
    }

    const tokens = await tokenResponse.json();
    const { access_token, refresh_token } = tokens;

    // Get user details from Google userinfo API
    const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: {
        Authorization: `Bearer ${access_token}`,
      },
    });

    if (!userInfoResponse.ok) {
      return res.status(400).json({
        success: false,
        error: 'Failed to fetch userinfo from Google',
      });
    }

    const userInfo = await userInfoResponse.json();
    const googleId = userInfo.sub;
    const email = userInfo.email;
    const name = userInfo.name;
    const avatar = userInfo.picture || null;

    // Check if user exists
    const [existingUsers] = await pool.execute<Array<{
      id: string;
      googleId: string;
      email: string;
      name: string;
      avatar: string | null;
      refreshToken: string | null;
    }>>(
      'SELECT * FROM `User` WHERE googleId = ?',
      [googleId]
    );

    let user;
    if (existingUsers.length > 0) {
      // Update existing user. Keep the existing refresh token if Google didn't return a new one.
      const updatedRefreshToken = refresh_token || existingUsers[0].refreshToken;

      await pool.execute(
        'UPDATE `User` SET email = ?, name = ?, avatar = ?, refreshToken = ? WHERE googleId = ?',
        [email, name, avatar, updatedRefreshToken, googleId]
      );
      user = {
        ...existingUsers[0],
        email,
        name,
        avatar,
        refreshToken: updatedRefreshToken,
      };
    } else {
      // Create new user
      const id = randomUUID();
      await pool.execute(
        'INSERT INTO `User` (id, googleId, email, name, avatar, refreshToken) VALUES (?, ?, ?, ?, ?, ?)',
        [id, googleId, email, name, avatar, refresh_token || null]
      );
      user = {
        id,
        googleId,
        email,
        name,
        avatar,
        refreshToken: refresh_token || null,
      };
    }

    res.json({
      success: true,
      data: {
        user,
        accessToken: access_token,
      },
    });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Validation error',
        details: error.errors,
      });
    }

    console.error('Error creating/updating user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create/update user',
    });
  }
});

/**
 * GET /api/users/:userId
 * Get user by ID
 */
router.get('/:userId', async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;

    const [users] = await pool.execute<Array<{
      id: string;
      googleId: string;
      email: string;
      name: string;
      avatar: string | null;
    }>>(
      'SELECT * FROM `User` WHERE id = ?',
      [userId]
    );

    if (users.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      });
    }

    res.json({
      success: true,
      data: users[0],
    });
  } catch (error: any) {
    console.error('Error fetching user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user',
    });
  }
});

export default router;
