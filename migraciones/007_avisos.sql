-- Avisos a socios (Braian 02/01/2027: aviso de que el 15% de bienvenida ya está activo). Una fila por socio y canal:
-- si ya salió bien no se vuelve a mandar (se puede reanudar sin duplicar).
CREATE TABLE IF NOT EXISTS avisos_enviados (
  aviso      text NOT NULL,
  cliente_id uuid NOT NULL REFERENCES clientes(id),
  canal      text NOT NULL CHECK (canal IN ('email','push')),
  ok         boolean NOT NULL,
  error      text,
  fecha      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aviso, cliente_id, canal)
);
