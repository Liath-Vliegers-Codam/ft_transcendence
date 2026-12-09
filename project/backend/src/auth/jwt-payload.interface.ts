export interface JwtPayload {
  sub: string;
  email?: string;
  is2faActive ?: boolean;
  /** User.tokenVersion at issue time; bumped on logout / password change. */
  tv?: number;
  jti?: string;
}

export interface AuthenticatedUser {
  userId: string;
}
