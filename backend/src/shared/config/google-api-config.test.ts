import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GOOGLE_REDIRECT_URI,
  DEFAULT_REMINDER_MINUTES,
  DEFAULT_SECONDARY_CALENDAR_NAME,
  GoogleApiConfigService,
  MINIMUM_CALENDAR_SCOPE,
} from './google-api-config';

describe('[T03 / SCRUM-10] GoogleApiConfigService — Dependencias y Variables de Google APIs', () => {
  it('carga valores por defecto seguros alineados con REQ-03 y HU-003 cuando las variables son vacías', () => {
    let loadedConfig = GoogleApiConfigService.loadConfiguration({});

    expect(loadedConfig.redirectUri).toBe(DEFAULT_GOOGLE_REDIRECT_URI);
    expect(loadedConfig.calendarAppName).toBe(DEFAULT_SECONDARY_CALENDAR_NAME);
    expect(loadedConfig.defaultReminderMinutes).toBe(DEFAULT_REMINDER_MINUTES);
    expect(loadedConfig.businessTimeZone).toBe('America/Bogota');
    expect(loadedConfig.isOAuthCredentialsConfigured).toBe(false);
    expect(loadedConfig.scopes).toContain(MINIMUM_CALENDAR_SCOPE);
    expect(loadedConfig.scopes).toContain('openid');
    expect(loadedConfig.scopes).toContain('email');
  });

  it('normaliza GOOGLE_SCOPES separados por comas o espacios y verifica el principio de mínimo privilegio', () => {
    let parsedScopes = GoogleApiConfigService.parseScopesList(
      'openid, email, https://www.googleapis.com/auth/calendar.app.created'
    );

    expect(parsedScopes).toEqual([
      'openid',
      'email',
      MINIMUM_CALENDAR_SCOPE,
    ]);
    expect(GoogleApiConfigService.isMinimumPrivilegeScopeSet(parsedScopes)).toBe(
      true
    );

    let overlyBroadScopes = [
      MINIMUM_CALENDAR_SCOPE,
      'https://www.googleapis.com/auth/calendar',
    ];
    expect(
      GoogleApiConfigService.isMinimumPrivilegeScopeSet(overlyBroadScopes)
    ).toBe(false);
  });

  it('reconoce credenciales OAuth configuradas e instancia OAuth2Client del SDK oficial googleapis', () => {
    let customConfig = GoogleApiConfigService.loadConfiguration({
      GOOGLE_CLIENT_ID: '1234567890-abc.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'GOCSPX-test-secret-unalspace',
      GOOGLE_REDIRECT_URI:
        'http://localhost:3001/api/google-calendar/oauth/callback',
      GOOGLE_SYNC_MAX_RETRIES: '4',
      FRONTEND_APP_URL: 'http://localhost:5173/',
    });

    expect(customConfig.isOAuthCredentialsConfigured).toBe(true);
    expect(customConfig.syncMaxRetries).toBe(4);
    expect(customConfig.frontendAppUrl).toBe('http://localhost:5173');

    let oauthClientInstance =
      GoogleApiConfigService.createOAuth2Client(customConfig);
    expect(oauthClientInstance).toBeDefined();

    let generatedAuthUrl = oauthClientInstance.generateAuthUrl({
      access_type: 'offline',
      scope: customConfig.scopes,
    });
    expect(generatedAuthUrl).toContain('accounts.google.com');
    expect(generatedAuthUrl).toContain(
      encodeURIComponent(MINIMUM_CALENDAR_SCOPE)
    );
  });

  it('lanza ApplicationError controlado (503) cuando faltan GOOGLE_CLIENT_ID o GOOGLE_CLIENT_SECRET', () => {
    let incompleteConfig = GoogleApiConfigService.loadConfiguration({
      GOOGLE_CLIENT_ID: 'solo-client-id',
      GOOGLE_CLIENT_SECRET: '',
    });

    expect(() =>
      GoogleApiConfigService.assertOAuthCredentialsConfigured(incompleteConfig)
    ).toThrow(/GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET/);
  });
});
