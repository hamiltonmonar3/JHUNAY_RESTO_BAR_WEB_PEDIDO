export function requireSRIPhaseOneEnvironment(value: string): "1" {
  if (value !== "1") {
    throw new Error(
      "La fase 1 solo permite el ambiente SRI de pruebas (SRI_AMBIENTE=1). Producción permanece bloqueada.",
    );
  }
  return value;
}
