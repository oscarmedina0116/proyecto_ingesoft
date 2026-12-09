/**
 * @file response-validation.ts
 * @description [T05 / SCRUM-9] Validación en tiempo de ejecución de las respuestas JSON del backend.
 *
 * `ApiClient.requestJson<T>()` solo hacía `payload as T`: si el backend cambiaba la forma de una
 * respuesta, la interfaz fallaba lejos del origen (p. ej. `undefined.map`). Estos validadores
 * comprueban la forma en el borde del cliente HTTP y reportan la ruta exacta del campo inválido.
 *
 * Sin dependencias externas a propósito: el frontend no incluye `zod` y así no se toca el lockfile.
 * Los objetos conservan las claves no declaradas para no romper campos que añadan otras ramas.
 */

export type ResponseValidator<T> = (value: unknown, path?: string) => T;

/** Error con la ruta del primer campo que no cumple el contrato esperado. */
export class ApiResponseValidationError extends Error {
  public readonly fieldPath: string;

  constructor(fieldPath: string, expectation: string) {
    super(`Respuesta del API inválida en "${fieldPath}": se esperaba ${expectation}.`);
    this.name = 'ApiResponseValidationError';
    this.fieldPath = fieldPath;
  }
}

const ROOT_PATH = '$';

function fail(path: string, expectation: string): never {
  throw new ApiResponseValidationError(path, expectation);
}

export function string(options: { nonEmpty?: boolean } = {}): ResponseValidator<string> {
  return (value, path = ROOT_PATH) => {
    if (typeof value !== 'string') {
      return fail(path, 'un texto');
    }
    if (options.nonEmpty && value.trim().length === 0) {
      return fail(path, 'un texto no vacío');
    }
    return value;
  };
}

export function number(options: { integer?: boolean; min?: number } = {}): ResponseValidator<number> {
  return (value, path = ROOT_PATH) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return fail(path, 'un número');
    }
    if (options.integer && !Number.isInteger(value)) {
      return fail(path, 'un número entero');
    }
    if (options.min !== undefined && value < options.min) {
      return fail(path, `un número mayor o igual a ${options.min}`);
    }
    return value;
  };
}

export function boolean(): ResponseValidator<boolean> {
  return (value, path = ROOT_PATH) =>
    typeof value === 'boolean' ? value : fail(path, 'un booleano');
}

export function oneOf<const TOptions extends readonly string[]>(
  allowedValues: TOptions
): ResponseValidator<TOptions[number]> {
  return (value, path = ROOT_PATH) =>
    typeof value === 'string' && (allowedValues as readonly string[]).includes(value)
      ? (value as TOptions[number])
      : fail(path, `uno de: ${allowedValues.join(', ')}`);
}

/** Acepta `null`; `undefined` (campo ausente) también se normaliza a `null`. */
export function nullable<T>(inner: ResponseValidator<T>): ResponseValidator<T | null> {
  return (value, path = ROOT_PATH) =>
    value === null || value === undefined ? null : inner(value, path);
}

export function arrayOf<T>(item: ResponseValidator<T>): ResponseValidator<T[]> {
  return (value, path = ROOT_PATH) => {
    if (!Array.isArray(value)) {
      return fail(path, 'una lista');
    }
    return value.map((element, index) => item(element, `${path}[${index}]`));
  };
}

/** Texto con formato de fecha-hora ISO 8601 interpretable por `Date`. */
export function isoDateTime(): ResponseValidator<string> {
  return (value, path = ROOT_PATH) => {
    let text = string({ nonEmpty: true })(value, path);
    return Number.isNaN(Date.parse(text)) ? fail(path, 'una fecha ISO 8601') : text;
  };
}

export function pattern(regex: RegExp, description: string): ResponseValidator<string> {
  return (value, path = ROOT_PATH) => {
    let text = string()(value, path);
    return regex.test(text) ? text : fail(path, description);
  };
}

type ShapeValidators<T> = { [K in keyof T]: ResponseValidator<T[K]> };

/**
 * Valida un objeto campo a campo. Las claves que no están en `shape` se conservan tal cual.
 */
export function object<T extends object>(shape: ShapeValidators<T>): ResponseValidator<T> {
  return (value, path = ROOT_PATH) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return fail(path, 'un objeto');
    }
    let source = value as Record<string, unknown>;
    let result: Record<string, unknown> = { ...source };
    for (let key of Object.keys(shape) as Array<keyof T & string>) {
      result[key] = shape[key](source[key], `${path}.${key}`);
    }
    return result as T;
  };
}

/**
 * Envoltorio estándar del backend `{ success: true, data }`: valida `success` y devuelve `data` validado.
 */
export function apiEnvelope<T>(data: ResponseValidator<T>): ResponseValidator<T> {
  return (value, path = ROOT_PATH) => {
    let envelope = object<{ success: boolean; data: unknown }>({
      success: boolean(),
      data: (inner) => inner,
    })(value, path);
    if (envelope.success !== true) {
      return fail(`${path}.success`, 'true');
    }
    return data(envelope.data, `${path}.data`);
  };
}
