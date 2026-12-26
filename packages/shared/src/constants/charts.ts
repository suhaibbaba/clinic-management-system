import { CHART_TYPE, type ChartType } from "@shared/enums";

export const CHART_GLYPHS = {
  [CHART_TYPE.TOOTH_FDI]: "tooth",
  [CHART_TYPE.BODY_REGION]: "bone",
} as const;
export type ChartGlyph = (typeof CHART_GLYPHS)[keyof typeof CHART_GLYPHS];

const CHART_BUSINESS_TYPES = {
  [CHART_TYPE.TOOTH_FDI]: "Dentist",
  [CHART_TYPE.BODY_REGION]: "MedicalClinic",
  [CHART_TYPE.NONE]: "MedicalClinic",
} as const;

export function chartBusinessType(chartTypes: readonly ChartType[]): string {
  const [only, ...others] = new Set(chartTypes.map((chart) => CHART_BUSINESS_TYPES[chart]));

  return only !== undefined && others.length === 0 ? only : "MedicalClinic";
}

export function chartGlyph(chartTypes: readonly ChartType[]): ChartGlyph | null {
  const glyphs = [
    ...new Set(
      chartTypes.flatMap((chart) => (chart === CHART_TYPE.NONE ? [] : [CHART_GLYPHS[chart]])),
    ),
  ];

  return glyphs.length === 1 ? (glyphs[0] ?? null) : null;
}
