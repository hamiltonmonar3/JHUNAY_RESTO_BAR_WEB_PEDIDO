import {
  createClient,
  type SupabaseClient,
} from "https://esm.sh/@supabase/supabase-js@2";
import {
  Ambiente,
  assertValid,
  type Factura,
  FetchSoapTransport,
  FormaPago,
  loadCertificate,
  SriClient,
  TipoComprobante,
  TipoEmision,
} from "sri-ec";
import { generarRide } from "sri-ec/ride";
import { separateIncludedVat } from "./invoice-calculation.ts";
import { requireSRIPhaseOneEnvironment } from "./sri-environment.ts";

type BuyerIdType = "04" | "05" | "06" | "07" | "08";
type CardPaymentKind = "credito" | "debito" | null;
type InvoiceStatus =
  | "pendiente"
  | "firmada"
  | "transmitiendo"
  | "en_proceso"
  | "autorizada"
  | "rechazada"
  | "error"
  | "externa";

interface InvoiceRecord {
  id: number;
  order_id: number;
  status: InvoiceStatus;
  buyer_id_type: BuyerIdType;
  buyer_id_number: string;
  buyer_name: string;
  buyer_email: string;
  buyer_address: string;
  card_payment_kind: CardPaymentKind;
  sequence_number: number | null;
  establishment: string | null;
  emission_point: string | null;
  access_key: string | null;
  authorization_number: string | null;
  authorized_at: string | null;
  environment: string | null;
  document_snapshot: Factura | null;
  signed_xml_path: string | null;
  authorized_xml_path: string | null;
  ride_pdf_path: string | null;
  updated_at: string;
}

interface OrderItemRow {
  id: number;
  product_id: number;
  quantity: number;
  unit_price: number | string;
  subtotal: number | string;
  products: { name: string } | { name: string }[] | null;
}

interface OrderRow {
  id: number;
  status: string;
  total_amount: number | string;
  payment_method: string | null;
  paid_at: string | null;
  order_items: OrderItemRow[];
}

interface PaymentTenderRow {
  payment_method: string;
  amount: number | string;
}

interface PaymentGroupRow {
  order_payment_tenders: PaymentTenderRow[];
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const bucketName = "sri-invoices";

function response(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function relationOne<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

function money(cents: number): string {
  return (cents / 100).toFixed(2);
}

function toCents(value: number | string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error("El pedido contiene un monto inválido.");
  }
  return Math.round(parsed * 100);
}

function messageList(value: unknown): {
  identificador: string;
  mensaje: string;
  tipo?: string;
  informacionAdicional?: string;
}[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      return { identificador: "", mensaje: String(entry) };
    }
    const message = entry as Record<string, unknown>;
    return {
      identificador: typeof message["identificador"] === "string"
        ? message["identificador"]
        : "",
      mensaje: typeof message["mensaje"] === "string"
        ? message["mensaje"]
        : "Respuesta del SRI",
      ...(typeof message["tipo"] === "string" ? { tipo: message["tipo"] } : {}),
      ...(typeof message["informacionAdicional"] === "string"
        ? { informacionAdicional: message["informacionAdicional"] }
        : {}),
    };
  });
}

function requiredEnv(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) {
    throw new Error(`Falta configurar el secreto ${name} en Supabase.`);
  }
  return value;
}

function ambienteFromValue(
  value: string,
): typeof Ambiente.Pruebas {
  requireSRIPhaseOneEnvironment(value);
  return Ambiente.Pruebas;
}

function localIssueDate(value: string | null): string {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) {
    throw new Error("La fecha de pago del pedido no es válida.");
  }
  return new Intl.DateTimeFormat("es-EC", {
    timeZone: "America/Guayaquil",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

function paymentCode(method: string, cardKind: CardPaymentKind): string {
  if (method === "efectivo") return FormaPago.EFECTIVO;
  if (method === "transferencia") return FormaPago.OTROS_SISTEMA_FINANCIERO;
  if (method === "tarjeta" && cardKind === "credito") {
    return FormaPago.TARJETA_CREDITO;
  }
  if (method === "tarjeta" && cardKind === "debito") {
    return FormaPago.TARJETA_DEBITO;
  }
  throw new Error("Selecciona si el pago con tarjeta fue de crédito o débito.");
}

function buildPaymentTotals(
  order: OrderRow,
  groups: PaymentGroupRow[],
  cardKind: CardPaymentKind,
  orderTotalCents: number,
): Factura["pagos"] {
  const amounts = new Map<string, number>();
  const tenders = groups.flatMap((group) => group.order_payment_tenders ?? []);

  if (tenders.length > 0) {
    for (const tender of tenders) {
      const code = paymentCode(tender.payment_method, cardKind);
      amounts.set(code, (amounts.get(code) ?? 0) + toCents(tender.amount));
    }
  } else {
    if (!order.payment_method || order.payment_method === "mixto") {
      throw new Error(
        "No se encontró el desglose de medios de pago de este pedido.",
      );
    }
    amounts.set(paymentCode(order.payment_method, cardKind), orderTotalCents);
  }

  const total = [...amounts.values()].reduce((sum, amount) => sum + amount, 0);
  if (total !== orderTotalCents) {
    throw new Error(
      "El desglose de pagos no coincide con el total del pedido; corrige el cobro antes de facturar.",
    );
  }
  return [...amounts.entries()].map(([formaPago, amount]) => ({
    formaPago,
    total: money(amount),
  }));
}

async function buildInvoiceDocument(
  supabase: SupabaseClient,
  invoice: InvoiceRecord,
  environment: string,
  establishment: string,
  emissionPoint: string,
  sequenceNumber: number,
): Promise<Factura> {
  const { data: orderData, error: orderError } = await supabase
    .from("orders")
    .select(
      "id, status, total_amount, payment_method, paid_at, order_items(id, product_id, quantity, unit_price, subtotal, products(name))",
    )
    .eq("id", invoice.order_id)
    .single();
  if (orderError) throw orderError;
  const order = orderData as unknown as OrderRow;
  if (order.status !== "pagado") {
    throw new Error(
      "Solo se puede emitir una factura cuando el pedido está completamente pagado.",
    );
  }
  if (!order.order_items?.length) {
    throw new Error("El pedido no tiene productos para facturar.");
  }

  const { data: groupData, error: groupError } = await supabase
    .from("order_payment_groups")
    .select("order_payment_tenders(payment_method, amount)")
    .eq("order_id", invoice.order_id);
  if (groupError) throw groupError;

  const grossCents = order.order_items.map((item) => toCents(item.subtotal));
  const lineTaxAmounts = grossCents.map(separateIncludedVat);
  const lineBaseCents = lineTaxAmounts.map((amount) => amount.baseCents);
  const lineTaxCents = lineTaxAmounts.map((amount) => amount.taxCents);
  const totalCents = grossCents.reduce((sum, gross) => sum + gross, 0);
  const baseCents = lineBaseCents.reduce((sum, base) => sum + base, 0);
  const taxCents = lineTaxCents.reduce((sum, tax) => sum + tax, 0);
  const orderTotalCents = toCents(order.total_amount);
  const accountingRequired = requiredEnv("SRI_OBLIGADO_CONTABILIDAD");
  if (accountingRequired !== "SI" && accountingRequired !== "NO") {
    throw new Error("SRI_OBLIGADO_CONTABILIDAD debe ser SI o NO.");
  }
  if (totalCents !== orderTotalCents) {
    throw new Error(
      "El total de los productos no coincide con el total pagado del pedido.",
    );
  }

  const details: Factura["detalles"] = order.order_items.map((item, index) => {
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("El pedido contiene una cantidad inválida.");
    }
    const product = relationOne(item.products);
    const lineBase = lineBaseCents[index];
    const unitBase = (lineBase / 100) / quantity;
    return {
      codigoPrincipal: String(item.product_id),
      descripcion: (product?.name ?? `Producto ${item.product_id}`).slice(
        0,
        300,
      ),
      cantidad: quantity.toFixed(2),
      precioUnitario: unitBase.toFixed(6),
      descuento: "0.00",
      precioTotalSinImpuesto: money(lineBase),
      impuestos: [{
        codigo: "2",
        codigoPorcentaje: "4",
        tarifa: "15.00",
        baseImponible: money(lineBase),
        valor: money(lineTaxCents[index]),
      }],
    };
  });

  return {
    tipo: TipoComprobante.Factura,
    infoTributaria: {
      ambiente: environment === "1" ? Ambiente.Pruebas : Ambiente.Produccion,
      razonSocial: requiredEnv("SRI_RAZON_SOCIAL"),
      nombreComercial: Deno.env.get("SRI_NOMBRE_COMERCIAL")?.trim() ||
        undefined,
      contribuyenteRimpe: Deno.env.get("SRI_CONTRIBUYENTE_RIMPE")?.trim() ||
        undefined,
      agenteRetencion: Deno.env.get("SRI_AGENTE_RETENCION")?.trim() ||
        undefined,
      ruc: requiredEnv("SRI_RUC"),
      estab: establishment,
      ptoEmi: emissionPoint,
      secuencial: String(sequenceNumber).padStart(9, "0"),
      dirMatriz: requiredEnv("SRI_DIRECCION_MATRIZ"),
      tipoEmision: TipoEmision.Normal,
    },
    fechaEmision: localIssueDate(new Date().toISOString()),
    dirEstablecimiento: Deno.env.get("SRI_DIRECCION_ESTABLECIMIENTO")?.trim() ||
      undefined,
    contribuyenteEspecial: Deno.env.get("SRI_CONTRIBUYENTE_ESPECIAL")?.trim() ||
      undefined,
    tipoIdentificacionComprador: invoice.buyer_id_type,
    razonSocialComprador: invoice.buyer_name,
    identificacionComprador: invoice.buyer_id_number,
    direccionComprador: invoice.buyer_address,
    totalSinImpuestos: money(baseCents),
    totalDescuento: "0.00",
    propina: "0.00",
    importeTotal: money(orderTotalCents),
    moneda: "DOLAR",
    obligadoContabilidad: accountingRequired,
    totalConImpuestos: [{
      codigo: "2",
      codigoPorcentaje: "4",
      baseImponible: money(baseCents),
      valor: money(taxCents),
    }],
    detalles: details,
    pagos: buildPaymentTotals(
      order,
      (groupData ?? []) as unknown as PaymentGroupRow[],
      invoice.card_payment_kind,
      orderTotalCents,
    ),
    infoAdicional: {
      Email: invoice.buyer_email,
    },
  };
}

async function uploadText(
  supabase: SupabaseClient,
  path: string,
  content: string,
  contentType: string,
): Promise<void> {
  const { error } = await supabase.storage.from(bucketName).upload(
    path,
    content,
    {
      contentType,
      upsert: true,
    },
  );
  if (error) throw error;
}

async function finishAuthorizedInvoice(
  supabase: SupabaseClient,
  invoice: InvoiceRecord,
  document: Factura,
  accessKey: string,
  authorizationNumber: string,
  authorizedAt: string,
  authorizedXml: string | undefined,
  sriMessages: unknown,
): Promise<void> {
  const basePath = `${invoice.order_id}/${accessKey}`;
  let authorizedXmlPath = invoice.authorized_xml_path;
  let ridePdfPath = invoice.ride_pdf_path;

  const { error: authorizationError } = await supabase.from("order_invoices")
    .update({
      status: "autorizada",
      access_key: accessKey,
      authorization_number: authorizationNumber,
      authorized_at: authorizedAt,
      sri_messages: messageList(sriMessages),
      error_message: null,
      updated_at: new Date().toISOString(),
    }).eq("id", invoice.id);
  if (authorizationError) throw authorizationError;

  if (authorizedXml && !authorizedXmlPath) {
    authorizedXmlPath = `${basePath}-autorizada.xml`;
    await uploadText(
      supabase,
      authorizedXmlPath,
      authorizedXml,
      "application/xml",
    );
  }

  if (!ridePdfPath) {
    const pdf = await generarRide({
      documento: document,
      claveAcceso: accessKey,
      autorizacion: { numero: authorizationNumber, fecha: authorizedAt },
      opciones: { codigoBarras: true, incluirQr: false },
    });
    ridePdfPath = `${basePath}.pdf`;
    const { error: pdfError } = await supabase.storage.from(bucketName).upload(
      ridePdfPath,
      pdf,
      {
        contentType: "application/pdf",
        upsert: true,
      },
    );
    if (pdfError) throw pdfError;
  }

  const { error: updateError } = await supabase.from("order_invoices").update({
    authorized_xml_path: authorizedXmlPath,
    ride_pdf_path: ridePdfPath,
    updated_at: new Date().toISOString(),
  }).eq("id", invoice.id);
  if (updateError) throw updateError;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return response({ error: "Método no permitido." }, 405);
  }

  const authorizationHeader = request.headers.get("Authorization");
  const token = authorizationHeader?.replace(/^Bearer\s+/i, "");
  if (!token) return response({ error: "Se requiere una sesión activa." }, 401);

  let input: Record<string, unknown>;
  try {
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return response({ error: "La solicitud de factura no es válida." }, 400);
    }
    input = body as Record<string, unknown>;
  } catch {
    return response({ error: "La solicitud de factura no es válida." }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return response({
      error: "La función de facturación no está configurada en Supabase.",
    }, 500);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorizationHeader! } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser(
    token,
  );
  if (authError || !authData.user) {
    return response({ error: "La sesión ya no es válida." }, 401);
  }
  const { data: role, error: roleError } = await userClient.rpc(
    "current_staff_role",
  );
  if (roleError || (role !== "Administrador" && role !== "Operador")) {
    return response({
      error: "Se requiere una cuenta activa de Administrador u Operador.",
    }, 403);
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let invoiceId: number;
  const action = input["action"];
  if (action === "emit") {
    const orderId = Number(input["orderId"]);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
      return response({ error: "El número del pedido no es válido." }, 400);
    }
    const buyerType = input["buyerIdType"];
    const cardKind = input["cardPaymentKind"];
    const buyerIdType = typeof buyerType === "string" ? buyerType : "";
    const buyerIdNumber = typeof input["buyerIdNumber"] === "string"
      ? input["buyerIdNumber"].trim()
      : "";
    const buyerName = typeof input["buyerName"] === "string"
      ? input["buyerName"].trim()
      : "";
    const buyerEmail = typeof input["buyerEmail"] === "string"
      ? input["buyerEmail"].trim()
      : "";
    const buyerAddress = typeof input["buyerAddress"] === "string"
      ? input["buyerAddress"].trim()
      : "";
    const cardPaymentKind: CardPaymentKind =
      cardKind === "credito" || cardKind === "debito" ? cardKind : null;
    if (
      !["04", "05", "06", "07", "08"].includes(buyerIdType) ||
      !buyerIdNumber || !buyerName || !buyerEmail || !buyerAddress ||
      (buyerIdType === "04" && !/^\d{13}$/.test(buyerIdNumber)) ||
      (buyerIdType === "05" && !/^\d{10}$/.test(buyerIdNumber)) ||
      (buyerIdType === "07" && buyerIdNumber !== "9999999999999") ||
      (cardKind !== null && cardKind !== "credito" && cardKind !== "debito")
    ) {
      return response({
        error: "Completa correctamente los datos del cliente para la factura.",
      }, 400);
    }
    const { data, error } = await userClient.rpc("request_order_invoice", {
      p_order_id: orderId,
      p_buyer_id_type: buyerIdType,
      p_buyer_id_number: buyerIdNumber,
      p_buyer_name: buyerName,
      p_buyer_email: buyerEmail,
      p_buyer_address: buyerAddress,
      p_card_payment_kind: cardPaymentKind,
    });
    if (error) return response({ error: error.message }, 400);
    invoiceId = Number(data);
  } else if (action === "retry") {
    invoiceId = Number(input["invoiceId"]);
    if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) {
      return response({ error: "La solicitud de factura no es válida." }, 400);
    }
  } else {
    return response({ error: "Acción de facturación desconocida." }, 400);
  }

  const { data: invoiceData, error: invoiceError } = await serviceClient
    .from("order_invoices")
    .select("*")
    .eq("id", invoiceId)
    .single();
  if (invoiceError) {
    return response({ error: "No se encontró la solicitud de factura." }, 404);
  }
  let invoice = invoiceData as unknown as InvoiceRecord;
  if (invoice.status === "externa") {
    return response({
      invoiceId,
      status: invoice.status,
      error: "Esta solicitud fue marcada como facturada en otro sistema.",
    }, 409);
  }
  if (invoice.status === "autorizada" && invoice.ride_pdf_path) {
    return response({ invoiceId, status: invoice.status }, 200);
  }
  if (invoice.status === "rechazada") {
    return response({
      invoiceId,
      status: invoice.status,
      error:
        "El SRI rechazó este comprobante. Corrige los datos y genera una nueva solicitud.",
    }, 409);
  }

  try {
    const environment = invoice.environment ?? requiredEnv("SRI_AMBIENTE");
    const ambiente = ambienteFromValue(environment);
    const establishment = invoice.establishment ??
      invoice.document_snapshot?.infoTributaria.estab ??
      requiredEnv("SRI_ESTABLECIMIENTO");
    const emissionPoint = invoice.emission_point ??
      invoice.document_snapshot?.infoTributaria.ptoEmi ??
      requiredEnv("SRI_PUNTO_EMISION");
    const certificateBase64 = requiredEnv("SRI_CERTIFICADO_BASE64");
    const certificatePassword = requiredEnv("SRI_CERTIFICADO_PASSWORD");

    if (invoice.access_key && !invoice.document_snapshot) {
      throw new Error(
        "La factura ya tiene clave de acceso pero falta su documento guardado. No se reenviará para evitar duplicados.",
      );
    }
    if (invoice.document_snapshot && invoice.sequence_number === null) {
      throw new Error(
        "La factura tiene un documento guardado sin secuencial. No se generará una clave nueva.",
      );
    }

    const document = invoice.document_snapshot ?? await buildInvoiceDocument(
      serviceClient,
      invoice,
      environment,
      establishment,
      emissionPoint,
      invoice.sequence_number ?? 1,
    );
    assertValid(document);
    const certificateBytes = Uint8Array.from(
      atob(certificateBase64.replace(/\s/g, "")),
      (character) => character.charCodeAt(0),
    );
    const certificate = loadCertificate(certificateBytes, certificatePassword);
    const sri = new SriClient({ ambiente, certificate });

    const sequenceResponse = await serviceClient.rpc(
      "reserve_sri_invoice_sequence",
      {
        p_invoice_id: invoice.id,
        p_environment: environment,
        p_establishment: establishment,
        p_emission_point: emissionPoint,
      },
    );
    if (sequenceResponse.error) throw sequenceResponse.error;
    const sequenceNumber = Number(sequenceResponse.data);
    invoice = { ...invoice, sequence_number: sequenceNumber, environment };
    if (!invoice.document_snapshot) {
      document.infoTributaria.secuencial = String(sequenceNumber).padStart(
        9,
        "0",
      );
    }
    let accessKey = invoice.access_key;
    let signedXml: string | null = null;
    let signedXmlPath = invoice.signed_xml_path;

    if (signedXmlPath) {
      const { data: xmlFile, error: downloadError } = await serviceClient
        .storage
        .from(bucketName)
        .download(signedXmlPath);
      if (downloadError) throw downloadError;
      signedXml = await xmlFile.text();
    }

    if (!signedXml || !accessKey) {
      const prepared = sri.prepare(document, accessKey ?? undefined);
      accessKey = prepared.claveAcceso;
      signedXml = prepared.signedXml;
      signedXmlPath = `${invoice.order_id}/${invoice.id}-${sequenceNumber}.xml`;
      await uploadText(
        serviceClient,
        signedXmlPath,
        signedXml,
        "application/xml",
      );

      const { error: snapshotError } = await serviceClient.from(
        "order_invoices",
      ).update({
        status: "firmada",
        access_key: accessKey,
        signed_xml_path: signedXmlPath,
        document_snapshot: document,
        environment,
        sequence_number: sequenceNumber,
        error_message: null,
        updated_at: new Date().toISOString(),
      }).eq("id", invoice.id);
      if (snapshotError) throw snapshotError;
      invoice = {
        ...invoice,
        access_key: accessKey,
        signed_xml_path: signedXmlPath,
        document_snapshot: document,
        status: "firmada",
      };
    } else if (!invoice.document_snapshot) {
      const { error: snapshotError } = await serviceClient.from(
        "order_invoices",
      ).update({
        document_snapshot: document,
        updated_at: new Date().toISOString(),
      }).eq("id", invoice.id);
      if (snapshotError) throw snapshotError;
    }

    const transport = new FetchSoapTransport();
    const previousAuthorization = accessKey
      ? await transport.autorizar(accessKey, ambiente)
      : null;
    if (previousAuthorization?.estado === "AUTORIZADO") {
      try {
        await finishAuthorizedInvoice(
          serviceClient,
          invoice,
          document,
          accessKey!,
          previousAuthorization.numeroAutorizacion ?? accessKey!,
          previousAuthorization.fechaAutorizacion ?? new Date().toISOString(),
          previousAuthorization.comprobante,
          previousAuthorization.mensajes,
        );
        return response({ invoiceId, status: "autorizada" }, 200);
      } catch (error) {
        return response({
          invoiceId,
          status: "autorizada",
          error: error instanceof Error
            ? `Factura autorizada; no se pudo generar o guardar el RIDE: ${error.message}`
            : "Factura autorizada; no se pudo generar o guardar el RIDE.",
        }, 200);
      }
    }

    const hadSubmission = invoice.status === "transmitiendo" ||
      invoice.status === "en_proceso";
    if (
      previousAuthorization?.estado === "EN PROCESO" &&
      invoice.status === "en_proceso"
    ) {
      return response({
        invoiceId,
        status: "en_proceso",
        messages: previousAuthorization.mensajes,
      }, 202);
    }
    if (
      previousAuthorization?.estado === "EN PROCESO" &&
      invoice.status === "transmitiendo" &&
      Date.now() - new Date(invoice.updated_at).getTime() < 180_000
    ) {
      return response({
        invoiceId,
        status: "en_proceso",
        messages: previousAuthorization.mensajes,
      }, 202);
    }

    const { error: sendingError } = await serviceClient.from("order_invoices")
      .update({
        status: "transmitiendo",
        updated_at: new Date().toISOString(),
      }).eq("id", invoice.id);
    if (sendingError) throw sendingError;
    invoice = {
      ...invoice,
      status: "transmitiendo",
      updated_at: new Date().toISOString(),
    };

    const reception = await transport.enviar(signedXml, ambiente);
    const authorization = await transport.autorizar(accessKey!, ambiente);
    if (authorization.estado === "AUTORIZADO") {
      try {
        await finishAuthorizedInvoice(
          serviceClient,
          invoice,
          document,
          accessKey!,
          authorization.numeroAutorizacion ?? accessKey!,
          authorization.fechaAutorizacion ?? new Date().toISOString(),
          authorization.comprobante,
          authorization.mensajes,
        );
        return response({ invoiceId, status: "autorizada" }, 200);
      } catch (error) {
        return response({
          invoiceId,
          status: "autorizada",
          error: error instanceof Error
            ? `Factura autorizada; no se pudo generar o guardar el RIDE: ${error.message}`
            : "Factura autorizada; no se pudo generar o guardar el RIDE.",
        }, 200);
      }
    }

    const messages = messageList([
      ...reception.mensajes,
      ...authorization.mensajes,
    ]);
    if (
      authorization.estado === "NO AUTORIZADO" ||
      (reception.estado === "DEVUELTA" && !hadSubmission)
    ) {
      const { error: rejectedError } = await serviceClient.from(
        "order_invoices",
      ).update({
        status: "rechazada",
        access_key: accessKey,
        sri_messages: messages,
        error_message: messages
          .map((message) =>
            [message.mensaje, message.informacionAdicional].filter(Boolean)
              .join(": ")
          )
          .filter(Boolean)
          .join(" · ") || "El SRI rechazó el comprobante.",
        updated_at: new Date().toISOString(),
      }).eq("id", invoice.id);
      if (rejectedError) throw rejectedError;
      return response({ invoiceId, status: "rechazada", messages }, 200);
    }

    const { error: pendingError } = await serviceClient.from("order_invoices")
      .update({
        status: "en_proceso",
        access_key: accessKey,
        sri_messages: messages,
        error_message: null,
        updated_at: new Date().toISOString(),
      }).eq("id", invoice.id);
    if (pendingError) throw pendingError;
    return response({
      invoiceId,
      status: "en_proceso",
      messages: messageList([...messages, ...authorization.mensajes]),
    }, 202);
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "No se pudo completar la comunicación con el SRI.";
    const { data: currentInvoice, error: statusError } = await serviceClient
      .from("order_invoices")
      .select("status")
      .eq("id", invoice.id)
      .single();
    if (statusError) {
      console.error(
        "No se pudo consultar el estado de la factura:",
        statusError.message,
      );
    }
    if (currentInvoice?.status === "autorizada") {
      return response({
        invoiceId,
        status: "autorizada",
        error:
          `Factura autorizada, pero ocurrió un error al guardar sus documentos: ${message}`,
      }, 200);
    }

    const { error: updateError } = await serviceClient.from("order_invoices")
      .update({
        status: invoice.access_key
          ? invoice.status === "en_proceso" ? "en_proceso" : "transmitiendo"
          : "error",
        error_message: message,
        updated_at: new Date().toISOString(),
      }).eq("id", invoice.id).neq("status", "autorizada");
    if (updateError) {
      console.error(
        "No se pudo guardar el error de emisión:",
        updateError.message,
      );
    }
    return response({
      invoiceId,
      status: invoice.access_key
        ? invoice.status === "en_proceso" ? "en_proceso" : "transmitiendo"
        : "error",
      error: message,
    }, 200);
  }
});
