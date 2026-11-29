export type Currency = "JPY";
export type WorkspaceId = string;
export type UserId = string;
export type MemberId = string;
export interface Clock {
  now(): Date;
}
export interface IdGenerator {
  next(): string;
}
export class Problem extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
export function requireThat(
  condition: unknown,
  code = "INVALID_INPUT",
): asserts condition {
  if (!condition) throw new Problem(code);
}
export function yen(value: unknown): number {
  requireThat(typeof value === "number" && Number.isSafeInteger(value));
  return value;
}
export function positive(value: unknown): number {
  const amount = yen(value);
  requireThat(amount > 0);
  return amount;
}
export function string(value: unknown): string {
  requireThat(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= 2048,
  );
  return value;
}
export async function digest(value: string | ArrayBuffer) {
  const bytes =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
}
