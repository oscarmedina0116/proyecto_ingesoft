import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * [Entrega 2 · Persistencia] Pruebas de integración contra una base PostgreSQL de PRUEBA.
 *
 * - Mismo motor que el proyecto (PostgreSQL 16+) y el mismo script maestro `database/DB-UnalSpace.sql`.
 * - Base separada de la de desarrollo: se toma de `TEST_DATABASE_URL`, su nombre debe terminar en `_test`
 *   y no puede ser la de `DATABASE_URL`. Se borra y se vuelve a crear al empezar.
 * - Cada prueba corre en una transacción que se deshace al final: no deja datos.
 *
 * Sin `TEST_DATABASE_URL` estas pruebas se SALTAN y Vitest lo muestra como "skipped".
 * Cómo prepararlas: README, sección "Entrega 2".
 */

dotenv.config();

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || '';
const MASTER_SQL = path.resolve(__dirname, '../../../../database/DB-UnalSpace.sql');
const GOOGLE_SYNC_SQL = path.resolve(__dirname, '../../../../database/06_google_calendar_sync.sql');

// Datos semilla de DB-UnalSpace.sql
const CAMILA = 'c0000000-0000-4ccc-cccc-000000000001';
const SANTIAGO = 'c0000000-0000-4ccc-cccc-000000000002';
const CANCHA_TECHADA_1 = 'b0000000-0000-4bbb-bbbb-000000000004';
const FUTBOL_SALA = 'a1b2c3d4-1111-4aaa-aaaa-000000000002';

/** Día hábil de la próxima semana a una hora local de Bogotá (lunes = 0). */
function nextWeekAt(weekdayOffset: number, localTime: string): string {
  return `((date_trunc('week', (now() AT TIME ZONE 'America/Bogota')::date + 7) + interval '${weekdayOffset} days' + time '${localTime}') AT TIME ZONE 'America/Bogota')`;
}

function databaseName(url: string): string {
  return new URL(url).pathname.replace(/^\//, '');
}

describe.skipIf(!TEST_DATABASE_URL)('[Entrega 2] Persistencia de HU-003 en PostgreSQL de prueba', () => {
  let db: Client;

  beforeAll(async () => {
    let testName = databaseName(TEST_DATABASE_URL);
    if (!testName.endsWith('_test')) {
      throw new Error(`TEST_DATABASE_URL debe apuntar a una base cuyo nombre termine en _test (llegó "${testName}").`);
    }
    if (process.env.DATABASE_URL && databaseName(process.env.DATABASE_URL) === testName) {
      throw new Error('TEST_DATABASE_URL no puede ser la misma base de DATABASE_URL.');
    }

    let adminUrl = new URL(TEST_DATABASE_URL);
    adminUrl.pathname = '/postgres';
    adminUrl.search = '';
    let admin = new Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${testName}" WITH (FORCE)`);
      await admin.query(`CREATE DATABASE "${testName}"`);
    } finally {
      await admin.end();
    }

    db = new Client({ connectionString: TEST_DATABASE_URL });
    await db.connect();
    await db.query("SET timezone = 'America/Bogota'");
    await db.query(fs.readFileSync(MASTER_SQL, 'utf-8'));
    let hasSyncTables = await db.query(
      "SELECT to_regclass('public.conexiones_google') IS NOT NULL AS present"
    );
    if (!hasSyncTables.rows[0].present) {
      await db.query(fs.readFileSync(GOOGLE_SYNC_SQL, 'utf-8'));
    }
  }, 60_000);

  afterAll(async () => {
    await db?.end();
  });

  beforeEach(async () => {
    await db.query('BEGIN');
  });

  afterEach(async () => {
    await db.query('ROLLBACK');
  });

  async function connectGoogle(usuarioId: string): Promise<string> {
    let result = await db.query(
      `INSERT INTO conexiones_google (usuario_id, google_email, calendario_id, refresh_token_cifrado, scopes_otorgados)
       VALUES ($1, 'unalspace@gmail.com', 'calendario-de-prueba', decode('0102030405', 'hex'),
               ARRAY['https://www.googleapis.com/auth/calendar.app.created'])
       RETURNING id`,
      [usuarioId]
    );
    return result.rows[0].id;
  }

  async function createReservation(usuarioId: string, weekdayOffset: number): Promise<string> {
    let result = await db.query(
      `INSERT INTO reservas (usuario_id, espacio_id, disciplina_id, fecha_inicio, fecha_fin, estado)
       VALUES ($1, $2, $3, ${nextWeekAt(weekdayOffset, '10:00')}, ${nextWeekAt(weekdayOffset, '11:00')}, 'CONFIRMADA')
       RETURNING id`,
      [usuarioId, CANCHA_TECHADA_1, FUTBOL_SALA]
    );
    return result.rows[0].id;
  }

  it('Escenario 2: una cita nueva de un estudiante conectado queda guardada como tarea CREAR en el outbox', async () => {
    // Arrange: Camila tiene su cuenta de Google conectada.
    let conexionId = await connectGoogle(CAMILA);

    // Act: agenda una cita el miércoles de la próxima semana.
    let reservaId = await createReservation(CAMILA, 2);

    // Assert: el trigger guardó la tarea con sus campos, lista para el worker.
    let stored = await db.query(
      `SELECT conexion_id, google_event_id, accion, estado, intentos
       FROM sincronizaciones_calendario WHERE reserva_id = $1`,
      [reservaId]
    );
    expect(stored.rowCount).toBe(1);
    expect(stored.rows[0]).toMatchObject({
      conexion_id: conexionId,
      google_event_id: reservaId.replace(/-/g, ''),
      accion: 'CREAR',
      estado: 'PENDIENTE',
      intentos: 0,
    });
  });

  it('BR-03.1: la cita de un estudiante sin conexión con Google se guarda, pero no genera ninguna tarea', async () => {
    // Arrange: Santiago nunca conectó Google.
    let before = await db.query('SELECT count(*)::int AS n FROM sincronizaciones_calendario');

    // Act: agenda una cita el jueves de la próxima semana.
    let reservaId = await createReservation(SANTIAGO, 3);

    // Assert: la reserva existe y el outbox no cambió.
    let reserva = await db.query('SELECT estado FROM reservas WHERE id = $1', [reservaId]);
    let after = await db.query('SELECT count(*)::int AS n FROM sincronizaciones_calendario');
    expect(reserva.rows[0].estado).toBe('CONFIRMADA');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('restricción: una conexión CONECTADA sin refresh token se rechaza y no queda ninguna fila', async () => {
    // Arrange
    await db.query('SAVEPOINT antes_de_insertar');

    // Act: se intenta guardar una conexión "activa" sin credencial (lo que pasaría si se negó el permiso).
    let caught: { code?: string; constraint?: string } | undefined;
    try {
      await db.query(
        `INSERT INTO conexiones_google (usuario_id, calendario_id, estado) VALUES ($1, 'calendario-de-prueba', 'CONECTADA')`,
        [SANTIAGO]
      );
    } catch (error) {
      caught = error as { code?: string; constraint?: string };
    }
    await db.query('ROLLBACK TO SAVEPOINT antes_de_insertar');

    // Assert: PostgreSQL lo rechaza con la restricción esperada y el estado anterior se conserva.
    expect(caught?.code).toBe('23514');
    expect(caught?.constraint).toBe('ck_conexion_activa_completa');
    let rows = await db.query('SELECT count(*)::int AS n FROM conexiones_google WHERE usuario_id = $1', [SANTIAGO]);
    expect(rows.rows[0].n).toBe(0);
  });
});
