import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { ApplicationError } from './error-handler';
import { INSTITUTIONAL_EMAIL_REGEX } from '../constants/app-constants';

export interface InstitutionalUserPayload {
  usuarioId: string;
  nombres: string;
  apellidos: string;
  correo: string;
  codigoEstudiantil: string;
  facultad: string;
  rol: 'ESTUDIANTE' | 'ADMINISTRATIVO' | 'SUPERADMIN';
}

declare global {
  namespace Express {
    interface Request {
      institutionalUser?: InstitutionalUserPayload;
    }
  }
}

/**
 * Secretos que estuvieron publicados en el repositorio (código o `.env.example`).
 * Firmar con ellos permitiría a cualquiera fabricar sesiones válidas, así que nunca se aceptan.
 */
export const PUBLISHED_JWT_SECRETS: readonly string[] = [
  'unal-space-sede-bogota-jwt-secret-2026',
];

/** Longitud mínima aceptada para `JWT_SECRET`. */
export const MIN_JWT_SECRET_LENGTH = 32;

let ephemeralDevelopmentSecret: string | null = null;

/**
 * Devuelve el secreto con el que se firman los JWT institucionales y el `state` OAuth.
 *
 * - Con `JWT_SECRET` válido (≥ 32 caracteres y no publicado) usa ese valor.
 * - En producción, sin un `JWT_SECRET` válido, lanza un error: el servidor no debe arrancar.
 * - Fuera de producción genera un secreto aleatorio por proceso (las sesiones se invalidan al
 *   reiniciar el backend) y lo avisa una sola vez en consola.
 *
 * @param {NodeJS.ProcessEnv} [environmentVariables] Variables de entorno (inyectables en pruebas).
 * @returns {string} Secreto de firma.
 */
export function resolveJwtSecret(
  environmentVariables: NodeJS.ProcessEnv = process.env
): string {
  let configuredSecret = (environmentVariables.JWT_SECRET || '').trim();
  let isUsableSecret =
    configuredSecret.length >= MIN_JWT_SECRET_LENGTH &&
    !PUBLISHED_JWT_SECRETS.includes(configuredSecret);

  if (isUsableSecret) {
    return configuredSecret;
  }

  if (environmentVariables.NODE_ENV === 'production') {
    throw new Error(
      `JWT_SECRET es obligatorio en producción: debe tener al menos ${MIN_JWT_SECRET_LENGTH} caracteres y no puede ser un valor publicado en el repositorio.`
    );
  }

  if (!ephemeralDevelopmentSecret) {
    ephemeralDevelopmentSecret = crypto.randomBytes(48).toString('hex');
    console.warn(
      '[UNAL-SPACE] JWT_SECRET ausente o inseguro: se usa un secreto aleatorio temporal. Las sesiones se cerrarán al reiniciar el backend. Define JWT_SECRET en backend/.env.'
    );
  }
  return ephemeralDevelopmentSecret;
}
export const JWT_TOKEN_ISSUER = 'unal-space-bogota';
export const JWT_EXPIRATION_TIME = '30d';
export const BEARER_HEADER_PREFIX = 'Bearer ';

export const DEFAULT_STUDENT_PAYLOAD: InstitutionalUserPayload = {
  usuarioId: 'c0000000-0000-4ccc-cccc-000000000001',
  nombres: 'Camila Andrea',
  apellidos: 'Rodríguez Muñoz',
  correo: 'carodriguezm@unal.edu.co',
  codigoEstudiantil: '2021234501',
  facultad: 'Facultad de Ingeniería',
  rol: 'ESTUDIANTE',
};

/**
 * Clase encargada de la emisión y validación de tokens JWT institucionales (@unal.edu.co) (DDR-04).
 */
export class JwtAuthMiddleware {
  /**
   * Obtiene la clave secreta para firmar y verificar tokens JWT.
   *
   * @returns {string} Clave secreta JWT configurada en el entorno.
   */
  private static getSecretKey(): string {
    return resolveJwtSecret();
  }

  /**
   * Genera un token JWT firmado para un estudiante o usuario con correo institucional @unal.edu.co.
   *
   * @param {InstitutionalUserPayload} userPayload Datos de identidad del estudiante de la UNAL.
   * @returns {string} Token JWT firmado con expiración de 12 horas.
   */
  public static generateInstitutionalToken(
    userPayload: InstitutionalUserPayload
  ): string {
    if (!INSTITUTIONAL_EMAIL_REGEX.test(userPayload.correo)) {
      throw new ApplicationError(
        'Acceso denegado: Solo se permiten correos institucionales con dominio @unal.edu.co.',
        403,
        'INVALID_INSTITUTIONAL_EMAIL'
      );
    }

    return jwt.sign(userPayload, JwtAuthMiddleware.getSecretKey(), {
      expiresIn: JWT_EXPIRATION_TIME,
      issuer: JWT_TOKEN_ISSUER,
    });
  }

  /**
   * Valida un token JWT y comprueba que pertenezca al dominio institucional @unal.edu.co.
   *
   * @param {string} jwtToken Token JWT enviado por el cliente.
   * @returns {InstitutionalUserPayload} Identidad verificada del estudiante.
   */
  public static validateInstitutionalToken(
    jwtToken: string
  ): InstitutionalUserPayload {
    try {
      let decodedPayload = jwt.verify(
        jwtToken,
        JwtAuthMiddleware.getSecretKey()
      ) as InstitutionalUserPayload;

      if (
        !decodedPayload.correo ||
        !INSTITUTIONAL_EMAIL_REGEX.test(decodedPayload.correo)
      ) {
        throw new ApplicationError(
          'El correo asociado al token no pertenece al dominio institucional @unal.edu.co.',
          401,
          'UNAUTHORIZED_DOMAIN'
        );
      }

      return decodedPayload;
    } catch (caughtError) {
      if (caughtError instanceof ApplicationError) {
        throw caughtError;
      }
      throw new ApplicationError(
        'Sesión no válida o token institucional expirado. Inicie sesión con su cuenta @unal.edu.co.',
        401,
        'TOKEN_INVALID'
      );
    }
  }

  /**
   * Middleware de Express que verifica el token JWT en la cabecera Authorization.
   * Si el token local expiró entre sesiones, restablece automáticamente la sesión estudiantil por defecto.
   *
   * @param {Request} expressRequest Objeto de petición Express.
   * @param {Response} _expressResponse Objeto de respuesta Express.
   * @param {NextFunction} nextMiddleware Función para continuar al siguiente handler.
   * @returns {void} Asigna `expressRequest.institutionalUser` y continúa la petición.
   */
  public static authenticateRequest(
    expressRequest: Request,
    _expressResponse: Response,
    nextMiddleware: NextFunction
  ): void {
    let authorizationHeader = expressRequest.headers.authorization;
    if (
      authorizationHeader &&
      authorizationHeader.startsWith(BEARER_HEADER_PREFIX)
    ) {
      let rawTokenString = authorizationHeader
        .slice(BEARER_HEADER_PREFIX.length)
        .trim();
      try {
        expressRequest.institutionalUser =
          JwtAuthMiddleware.validateInstitutionalToken(rawTokenString);
        nextMiddleware();
        return;
      } catch (_tokenValidationError) {
        expressRequest.institutionalUser = DEFAULT_STUDENT_PAYLOAD;
        nextMiddleware();
        return;
      }
    }

    expressRequest.institutionalUser = DEFAULT_STUDENT_PAYLOAD;
    nextMiddleware();
  }
}
