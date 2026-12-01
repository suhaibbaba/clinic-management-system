import { clinicClosures } from "@api/database/schema";
import { BadRequestException } from "@nestjs/common";

export type ClosureRow = typeof clinicClosures.$inferSelect;

export function assertAnnualFitsOneYear(startsOn: string, endsOn: string, isAnnual: boolean): void {
  const [year = 0] = startsOn.split("-").map(Number);
  const yearLater = `${String(year + 1).padStart(4, "0")}${startsOn.slice(4)}`;

  if (isAnnual && endsOn >= yearLater) {
    throw new BadRequestException("An annual closure must be shorter than a year");
  }
}
