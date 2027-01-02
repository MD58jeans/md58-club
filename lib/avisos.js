// Aviso a los socios: "tu 15% del Club ya está activo" (Braian 02/01/2027). Email a todos los socios con el 15% sin usar
// + notificación a los que tienen avisos activos. Cada envío queda en avisos_enviados: si se corta (cupo del proveedor de
// email, reinicio), se vuelve a lanzar y sigue donde quedó, sin mandar dos veces al mismo socio.
'use strict';
const AVISO_15 = 'bienvenida15_activo_2027_01';
const espera = ms => new Promise(r => setTimeout(r, ms));

function textos(cl, link) {
  return {
    asunto: '¡Tu 15% del MD58 Club ya está activo! 🎉',
    texto: `Hola ${cl.nombre}!\n\nDel 2 al 31 de enero tenés 15% OFF en una compra en cualquier local MD58, en productos de línea (no en liquidación ni en prendas con otra promo).\n\n`
      + `Decile tu DNI al vendedor o mostrale tu tarjeta del Club.\n\nTu tarjeta: ${link}\n(Abrila en el celular y guardala en la pantalla de inicio para tenerla siempre a mano.)\n\n`
      + `Te esperamos!\nMD58\n\n—\nRecibís este mail porque sos socio del MD58 Club. El beneficio es personal y se usa una sola vez.`,
    push: { titulo: 'Tu 15% del MD58 Club ya está activo 🎉', cuerpo: 'Del 2 al 31/1: 15% en una compra, en productos de línea. Mostrá tu tarjeta en la caja.', url: '/tarjeta' },
  };
}

function crearAvisos({ pool, correo, push, linkTarjeta, auditar }) {
  const estado = { corriendo: false, programado_para: null, inicio: null, fin: null, email_ok: 0, email_error: 0, push_ok: 0, push_error: 0, frenado: null, ultimo_error: null };
  let timer = null;

  async function pendientes() {
    return (await pool.query(`SELECT c.id, c.nombre, c.email, c.token_version,
        EXISTS (SELECT 1 FROM dispositivos d WHERE d.cliente_id=c.id AND d.activo) AS con_push,
        EXISTS (SELECT 1 FROM avisos_enviados a WHERE a.aviso=$1 AND a.cliente_id=c.id AND a.canal='email' AND a.ok) AS email_hecho,
        EXISTS (SELECT 1 FROM avisos_enviados a WHERE a.aviso=$1 AND a.cliente_id=c.id AND a.canal='push' AND a.ok) AS push_hecho
      FROM clientes c JOIN beneficios b ON b.cliente_id=c.id AND b.tipo='bienvenida' AND b.estado='asignado'
      WHERE c.fecha_alta IS NOT NULL ORDER BY c.fecha_alta`, [AVISO_15])).rows;
  }
  async function anotar(clienteId, canal, ok, error) {
    await pool.query(`INSERT INTO avisos_enviados (aviso, cliente_id, canal, ok, error) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (aviso, cliente_id, canal) DO UPDATE SET ok=EXCLUDED.ok, error=EXCLUDED.error, fecha=now()`, [AVISO_15, clienteId, canal, ok, error || null]);
  }
  async function correr({ pausaMs = 600 } = {}) {
    if (estado.corriendo) return;
    Object.assign(estado, { corriendo: true, programado_para: null, inicio: new Date().toISOString(), fin: null, frenado: null });
    try {
      await auditar('aviso_inicio', null, 'agente-crm', { aviso: AVISO_15 });
      for (const cl of await pendientes()) {
        const t = textos(cl, linkTarjeta(cl));
        if (cl.con_push && !cl.push_hecho && push.activo) {
          const r = await push.enviar(pool, cl.id, t.push).catch(e => ({ enviados: 0, fallidos: 1, e }));
          const ok = r.enviados > 0; await anotar(cl.id, 'push', ok, ok ? null : 'sin entrega'); estado[ok ? 'push_ok' : 'push_error']++;
        }
        if (cl.email && !cl.email_hecho && !estado.frenado) {
          const r = await correo.enviar({ para: cl.email, asunto: t.asunto, texto: t.texto });
          await anotar(cl.id, 'email', !!r.ok, r.ok ? null : String(r.status || '') + ' ' + String(r.error || '').slice(0, 150));
          if (r.ok) estado.email_ok++; else { estado.email_error++; estado.ultimo_error = `${r.status || ''} ${r.error || ''}`.slice(0, 200); }
          if (r.status === 429 || r.status === 403) estado.frenado = 'El proveedor de email frenó los envíos (cupo o límite). Se puede reanudar más tarde sin duplicar.';
          await espera(pausaMs);   // Resend acepta ~2 por segundo
        }
      }
    } catch (e) { estado.ultimo_error = e.message; console.error('[aviso] ' + e.message); }
    estado.corriendo = false; estado.fin = new Date().toISOString();
    await auditar('aviso_fin', null, 'agente-crm', { aviso: AVISO_15, ...estado }).catch(() => {});
  }
  return {
    AVISO_15, textos, estado,
    async resumen() {
      const p = await pendientes();
      const [h] = (await pool.query(`SELECT count(*) FILTER (WHERE canal='email' AND ok)::int AS email_ok, count(*) FILTER (WHERE canal='email' AND NOT ok)::int AS email_error,
          count(*) FILTER (WHERE canal='push' AND ok)::int AS push_ok, count(*) FILTER (WHERE canal='push' AND NOT ok)::int AS push_error FROM avisos_enviados WHERE aviso=$1`, [AVISO_15])).rows;
      return { aviso: AVISO_15, socios_con_15_sin_usar: p.length, faltan_email: p.filter(x => x.email && !x.email_hecho).length,
        faltan_push: p.filter(x => x.con_push && !x.push_hecho).length, historico: h, proceso: { ...estado } };
    },
    /** Lanza el envío ahora o a una hora (ISO). Devuelve cuándo arranca. */
    lanzar({ desde = null, pausaMs } = {}) {
      if (estado.corriendo) return { ok: false, error: 'ya está corriendo' };
      if (timer) { clearTimeout(timer); timer = null; }
      const ms = desde ? Math.max(0, new Date(desde).getTime() - Date.now()) : 0;
      if (ms > 0) { estado.programado_para = new Date(Date.now() + ms).toISOString(); timer = setTimeout(() => { timer = null; correr({ pausaMs }); }, ms); }
      else setImmediate(() => correr({ pausaMs }));
      return { ok: true, arranca: new Date(Date.now() + ms).toISOString() };
    },
    cancelar() { if (timer) { clearTimeout(timer); timer = null; estado.programado_para = null; return true; } return false; },
    async prueba(para) {   // un solo mail de muestra (sin link personal) a una casilla de MD58
      const t = textos({ nombre: 'Braian' }, linkTarjeta(null));
      return correo.enviar({ para, asunto: '[PRUEBA] ' + t.asunto, texto: t.texto });
    },
  };
}
module.exports = { crearAvisos };
