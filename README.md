# Jhunay Resto Bar

Aplicación Angular para pedidos y ventas. La raíz abre un login independiente y el panel solo aparece con sesión de personal activa. Angular consume Supabase mediante su API HTTPS; no abre conexiones PostgreSQL desde el navegador.

## Inicio local

```bash
npm install
npm start
```

Abre `http://localhost:4200/`.

## Preparar Supabase

La URL y la clave pública están en `src/environments/environment.ts`. En el frontend solo debe usarse la publishable key o la clave `anon`; nunca añadas `service_role` ni credenciales PostgreSQL.

1. En Supabase Auth, crea un usuario por cada empleado, usando el mismo correo que aparece en `public.users.email`. Configura una clave alfanumérica propia de 6 a 12 caracteres (solo letras y números) como contraseña de Auth y confirma la cuenta. No reutilices claves de prueba.
2. Aplica las migraciones del proyecto con `npx supabase db push`. La primera agrega `username`, el vínculo con Auth, RLS y las funciones transaccionales; las siguientes habilitan las escrituras de administración, la RPC auditada de inventario y los campos públicos del Menú Digital.
3. Instala y autentica Supabase CLI, enlaza el proyecto y despliega la función. `supabase login` solicitará un Access Token creado en el dashboard; introdúcelo directamente en el terminal, nunca en el código ni en el chat:

```bash
npm install --save-dev supabase
npx supabase login
npx supabase link --project-ref nzqluplbbpwqzgcsriex
npx supabase functions deploy login-with-pin
```

La función usa `SUPABASE_SERVICE_ROLE_KEY` únicamente en el entorno servidor de Supabase. No la copies a Angular ni a `environment.ts`. El endpoint entrega errores genéricos y delega la comprobación del PIN a Supabase Auth; el campo `users.password` no se consulta.

### Cierres de caja

El efectivo esperado es apertura más ingresos en efectivo menos egresos diarios en efectivo. Las transferencias se muestran por separado, descontando sus egresos diarios; el total del historial incluye además las ventas con tarjeta.

La migración `202611100001_reconcile_cash_closures.sql` debe aplicarse antes de desplegar la versión de la interfaz que la utiliza. Antes de recalcular el historial guarda los importes originales en `cash_closure_reconciliation_backup`. Marca para revisión manual los días con varios cierres y los cierres cuyos movimientos actuales no permiten una reconstrucción coherente; no modifica sus importes. Los demás cierres se recalculan con los movimientos disponibles actualmente, que podrían haber sido editados después del cierre. Se recomienda respaldar la base de datos antes de aplicar la migración y revisar los resultados.

### Eliminar pedidos servidos

La migración `202611220001_delete_served_orders.sql` habilita esta acción solo para Administrador y exige una clave adicional, validada en Supabase. Tras aplicarla, configura la clave desde el SQL Editor con una clave aleatoria de 20 a 72 caracteres ASCII. Reemplaza el texto de ejemplo y ejecútalo; la base guarda únicamente su hash. Para cambiarla, vuelve a ejecutar la consulta con la nueva clave:

```sql
INSERT INTO private.order_deletion_key (id, key_hash)
VALUES (true, extensions.crypt('REEMPLAZA_POR_UNA_CLAVE_ALEATORIA', extensions.gen_salt('bf')))
ON CONFLICT (id) DO UPDATE
SET key_hash = EXCLUDED.key_hash,
    configured_at = CURRENT_TIMESTAMP;
```

La clave no debe incluirse en el código ni compartirse. La función de base de datos impide borrar pedidos pagados o en otros estados, devuelve al inventario los productos con control de existencias y libera la mesa cuando ya no tiene pedidos activos.

### Facturación electrónica de Ecuador (SRI)

Las migraciones `202611230001_sri_order_invoices.sql` y `202611230002_invoice_request_at_payment.sql` crean el historial protegido, la cola de pedidos marcados para facturar, una carpeta privada en Storage y los secuenciales por ambiente, establecimiento y punto de emisión. Aplica ambas antes de desplegar la interfaz y la función:

```bash
npx supabase db push
npx supabase functions deploy sri-invoice
```

Configura los datos del emisor y la firma en el dashboard del proyecto: **Edge Functions → Secrets → Add new secret**. No hay que subir el certificado desde la aplicación; se guarda como secreto para que solo lo lea la función de servidor. No lo guardes en Angular, en la base de código ni en Git:

- `SRI_AMBIENTE`: usa `1` durante la fase 1. La función rechaza `2` para mantener producción bloqueada.
- `SRI_RUC`, `SRI_RAZON_SOCIAL`, `SRI_DIRECCION_MATRIZ`.
- `SRI_ESTABLECIMIENTO` y `SRI_PUNTO_EMISION`: códigos de tres dígitos autorizados por el SRI.
- `SRI_OBLIGADO_CONTABILIDAD`: `SI` o `NO`.
- `SRI_CERTIFICADO_BASE64`: contenido del archivo `.p12` codificado en Base64.
- `SRI_CERTIFICADO_PASSWORD`: contraseña del certificado.
- Opcionales cuando correspondan: `SRI_NOMBRE_COMERCIAL`, `SRI_DIRECCION_ESTABLECIMIENTO`, `SRI_CONTRIBUYENTE_ESPECIAL`, `SRI_AGENTE_RETENCION` y `SRI_CONTRIBUYENTE_RIMPE`.

Para cargar la firma, convierte el archivo `.p12` a Base64 y copia el resultado en el secreto `SRI_CERTIFICADO_BASE64`; agrega su contraseña en `SRI_CERTIFICADO_PASSWORD`. Puedes hacerlo desde el dashboard o con Supabase CLI y un archivo local `.env.sri` (ignorado por Git):

```powershell
$env:SRI_CERTIFICADO_BASE64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\RUTA\certificado.p12"))
npx supabase secrets set --project-ref <ref-del-proyecto> --env-file .env.sri
```

Incluye en `.env.sri` los nombres y valores requeridos listados arriba, incluida la salida Base64 del comando. No pegues secretos en el chat ni los guardes en un archivo versionado. Supabase ya proporciona a la función las variables `SUPABASE_URL`, `SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY`; no copies la clave de servicio a la aplicación.

```dotenv
SRI_AMBIENTE=1
SRI_RUC=
SRI_RAZON_SOCIAL=
SRI_DIRECCION_MATRIZ=
SRI_ESTABLECIMIENTO=001
SRI_PUNTO_EMISION=001
SRI_OBLIGADO_CONTABILIDAD=SI
SRI_CERTIFICADO_BASE64=
SRI_CERTIFICADO_PASSWORD=
```

Al cobrar, marca **Solicitar factura** para que el pedido entre en la pestaña **Facturas**, incluso si el pago se divide en varias partes. El pedido queda en espera hasta completarse el pago; entonces puedes abrirlo desde esa pestaña para ingresar identificación, razón social, correo y dirección. Si hubo pago con tarjeta, selecciona crédito o débito. Facturas permite filtrar por estado y por fechas. El sistema separa el 15% incluido en los precios, conserva una sola clave de acceso por intento y permite descargar el XML y el RIDE. El RIDE no se envía por correo automáticamente.

**Fase 1: pruebas únicamente.** Configura `SRI_AMBIENTE=1`; la función bloquea cualquier otro ambiente y las facturas emitidas en pruebas no tienen validez tributaria. La habilitación de producción queda para una segunda fase, después de validar comprobantes autorizados, confirmar los datos y el certificado del emisor, y ajustar `private.sri_invoice_sequences` al último secuencial ya utilizado para el ambiente, establecimiento y punto de emisión. Si no existen comprobantes previos en producción, el primer secuencial será `000000001`. Los ambientes de pruebas y producción mantienen contadores independientes.

### Categorías disponibles para pedidos

La migración `202611230003_category_order_availability.sql` agrega el estado **Disponible para pedidos** a cada categoría y vuelve obligatoria la categoría de los productos. Los productos antiguos sin categoría se asignan a **General** para conservarlos. Al desactivar una categoría, sus productos dejan de mostrarse en la selección de pedidos y la base de datos también impide agregarlos a pedidos nuevos.

Para el primer administrador, usa un perfil existente en `public.users` y crea su cuenta Auth con el mismo email. Para nuevos empleados, crea primero el perfil desde **Personal** y luego la cuenta confirmada en Auth con el mismo correo; el trigger la vincula al perfil. El formulario de Personal no guarda PIN.

La migración revoca a `anon` y `authenticated` el acceso directo a `users.password`, pero no borra los valores preexistentes. Después de crear y probar las cuentas Auth, elimina los PIN en texto plano ejecutando en SQL Editor:

```sql
UPDATE public.users SET password = NULL;
```

Los roles `admin` y `caja`/`cajero` pueden consultar todos los pedidos; `mesero` solo los propios. Solo administración y caja pueden cobrar. Productos disponibles y categorías tienen lectura pública; las operaciones de pedido, pago e inventario pasan por funciones SQL transaccionales.

## Interfaz

- Tailwind CSS está disponible en las plantillas Angular; las utilidades se generan desde `src`, sin activar el reset Preflight para conservar los estilos actuales.
- `/login`: acceso independiente con usuario y PIN.
- `/pedidos`: carrito, selección de mesa y estados de cocina.
- `/ventas`: consulta y cobro de pedidos servidos; se puede pagar toda la cuenta o repartir productos/cantidades por persona, combinando efectivo, tarjeta y transferencia. Al cobrar se puede marcar la solicitud de factura; la pestaña **Facturas** muestra pedidos en espera, solicitudes y comprobantes SRI, con filtros por estado y fecha. El tab Ingresos adicionales permite registrar, editar y eliminar ingresos manuales en efectivo o transferencia, consultar el desglose por fecha, método y origen, y ver el número de movimientos en la pestaña.
- `/reservas`: registra y administra reservas con cliente, mesa, fecha, hora, número de personas y abono opcional en efectivo o transferencia. Los abonos se contabilizan como ingresos adicionales de la caja abierta; está disponible para Administrador y Operador.
- `/productos`: CRUD de productos, categorías y promociones, solo para `admin`. Las categorías y productos tienen opciones independientes para pedidos y para el Menú Digital externo; cada producto debe pertenecer a una categoría. Las promociones son ofertas independientes con precio y días semanales, y se pueden activar u ocultar del Menú Digital externo; no modifican pedidos ni ventas.
- `/mesas`: CRUD de mesas y capacidades, solo para `admin`.
- `/inventario`: stock y registro auditable de entradas, salidas y ajustes; el historial no se elimina.
- `/personal`: perfiles y roles; los empleados se desactivan para conservar sus pedidos históricos.
- `/personas`: saldos por cobrar y por pagar, con cobros y pagos registrados como ingresos adicionales o egresos del día, según el método de pago y con caja abierta.

Las rutas administrativas están protegidas por un guard de rol y por políticas RLS. Cambiar existencias desde Menú no está permitido; usa los movimientos de Inventario.

La cabecera de acceso usa temporalmente una fotografía gastronómica remota y una composición naranja/negro. El banner exacto adjunto no está como archivo en el workspace; para usarlo, guárdalo como `public/jhunay-header.png` y reemplaza la imagen de `src/app/features/auth/login.page.html`.

Build: `npm run build`. Pruebas: `npm test -- --watch=false`.
