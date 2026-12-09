import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-oauth2';
import axios from 'axios';

interface FortyTwoUser {
  id: number;
  email: string;
  login: string;
  usual_full_name?: string | null;
}

@Injectable()
export class FortyTwoStrategy extends PassportStrategy(Strategy, '42') {
  constructor() {
    
    const clientID = process.env.FORTYTWO_CLIENT_ID;
    const clientSecret = process.env.FORTYTWO_CLIENT_SECRET;
    const callbackURL = process.env.FORTYTWO_CALLBACK_URL;

    if (!clientID || !clientSecret || !callbackURL) {
    throw new Error('42 OAuth environment variables are not configured');
    }

    super({
      authorizationURL: 'https://api.intra.42.fr/oauth/authorize',
      tokenURL: 'https://api.intra.42.fr/oauth/token',
      clientID,
      clientSecret,
      callbackURL,
    });
  }

  async validate(accessToken: string) {
    let user: FortyTwoUser;
    try {
      const res = await axios.get<FortyTwoUser>(
        'https://api.intra.42.fr/v2/me',
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          timeout: 5000,
        },
      );
      user = res.data;
    } catch {
      throw new UnauthorizedException('auth.errors.oauthEmailMissing');
    }

    if (!user?.id || !user.email) {
      throw new UnauthorizedException('auth.errors.oauthEmailMissing');
    }

    return {
      provider: '42',
      providerId: String(user.id),
      email: user.email,
      displayName: user.usual_full_name || user.login,
      // Intra emails are school-issued, not user-supplied.
      emailVerified: true,
    };
  }
}