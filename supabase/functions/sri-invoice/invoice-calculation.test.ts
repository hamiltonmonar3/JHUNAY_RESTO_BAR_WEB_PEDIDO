import { separateIncludedVat } from "./invoice-calculation.ts";
import { requireSRIPhaseOneEnvironment } from "./sri-environment.ts";
import {
  Ambiente,
  assertValid,
  type Factura,
  FormaPago,
  TipoComprobante,
  TipoEmision,
} from "sri-ec";
import { generarRide } from "sri-ec/ride";

Deno.test("separates included 15% VAT from a whole-dollar amount", () => {
  const result = separateIncludedVat(11_500);
  if (result.baseCents !== 10_000 || result.taxCents !== 1_500) {
    throw new Error(`Unexpected tax split: ${JSON.stringify(result)}`);
  }
});

Deno.test("rounds included VAT to cents while preserving the original gross total", () => {
  const result = separateIncludedVat(1_000);
  if (
    result.baseCents !== 870 || result.taxCents !== 130 ||
    result.baseCents + result.taxCents !== 1_000
  ) {
    throw new Error(`Unexpected tax split: ${JSON.stringify(result)}`);
  }
});

Deno.test("rejects invalid cent amounts", () => {
  let rejected = false;
  try {
    separateIncludedVat(Number.NaN);
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error("Invalid amounts must be rejected.");
});

Deno.test("phase 1 accepts only the SRI test environment", () => {
  if (requireSRIPhaseOneEnvironment("1") !== "1") {
    throw new Error("Phase 1 must use the SRI test environment.");
  }

  let productionRejected = false;
  try {
    requireSRIPhaseOneEnvironment("2");
  } catch {
    productionRejected = true;
  }
  if (!productionRejected) {
    throw new Error("Production must remain blocked during phase 1.");
  }
});

Deno.test("generates a RIDE PDF in the Edge Function runtime", async () => {
  const document: Factura = {
    tipo: TipoComprobante.Factura,
    infoTributaria: {
      ambiente: Ambiente.Pruebas,
      razonSocial: "RESTAURANTE DEMO",
      ruc: "1790011001001",
      estab: "001",
      ptoEmi: "001",
      secuencial: "000000001",
      dirMatriz: "Quito, Ecuador",
      tipoEmision: TipoEmision.Normal,
    },
    fechaEmision: "01/01/2026",
    tipoIdentificacionComprador: "05",
    razonSocialComprador: "CLIENTE DEMO",
    identificacionComprador: "1234567890",
    direccionComprador: "Quito",
    totalSinImpuestos: "10.00",
    totalDescuento: "0.00",
    propina: "0.00",
    importeTotal: "11.50",
    moneda: "DOLAR",
    obligadoContabilidad: "NO",
    totalConImpuestos: [{
      codigo: "2",
      codigoPorcentaje: "4",
      baseImponible: "10.00",
      valor: "1.50",
    }],
    detalles: [{
      codigoPrincipal: "1",
      descripcion: "Producto demo",
      cantidad: "1.00",
      precioUnitario: "10.000000",
      descuento: "0.00",
      precioTotalSinImpuesto: "10.00",
      impuestos: [{
        codigo: "2",
        codigoPorcentaje: "4",
        tarifa: "15.00",
        baseImponible: "10.00",
        valor: "1.50",
      }],
    }],
    pagos: [{ formaPago: FormaPago.EFECTIVO, total: "11.50" }],
  };
  const accessKey = "1234567890123456789012345678901234567890123456789";
  assertValid(document);
  const pdf = await generarRide({
    documento: document,
    claveAcceso: accessKey,
    autorizacion: { numero: accessKey, fecha: "01/01/2026 10:00:00" },
  });
  if (new TextDecoder().decode(pdf.slice(0, 4)) !== "%PDF") {
    throw new Error("The RIDE output is not a PDF.");
  }
});
