import source from "./inspection-source.json";

export type InspectionFileError = "errorEmpty" | "errorSize" | "errorType";

export interface InspectionFinding {
  id: string;
  level: "issue" | "review";
  location: string;
  original: string;
  title: string;
  detail: string;
  suggestion: string;
  sourceTitle: string;
  sourceLocation: string;
  sourceType: string;
  sourceExcerpt: string;
  sourceNote: string;
}

export interface InspectionRun {
  name: string;
  startedAt: string;
  id: string;
}

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export function validateInspectionFile(file: Pick<File, "name" | "size">): InspectionFileError | null {
  if (file.size === 0) return "errorEmpty";
  if (file.size > MAX_FILE_BYTES) return "errorSize";
  if (!/\.(pdf|md)$/i.test(file.name)) return "errorType";
  return null;
}

export function getInspectionFindings(): InspectionFinding[] {
  return source.findings
    .map((finding) => ({ ...finding, level: finding.level as InspectionFinding["level"] }));
}

export function countInspectionFindings(findings: InspectionFinding[]) {
  return {
    issues: findings.filter((finding) => finding.level === "issue").length,
    reviews: findings.filter((finding) => finding.level === "review").length,
  };
}
