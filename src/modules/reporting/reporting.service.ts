import { BadRequestException, Injectable } from '@nestjs/common';
import { ReportingRepository } from './reporting.repository';
import { projectDailyReport } from './reporting-projection';

export interface DailyReportRangeInput {
  from: string;
  to: string;
}

function validDate(value: string, field: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadRequestException(`${field} must use YYYY-MM-DD`);
  }
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException(`${field} must be a valid date`);
  }
  return value;
}

@Injectable()
export class ReportingService {
  constructor(private readonly repository: ReportingRepository) {}

  async dailyReport(shopId: string, input: DailyReportRangeInput) {
    const from = validDate(input.from, 'from');
    const to = validDate(input.to, 'to');
    if (from > to)
      throw new BadRequestException('from must be on or before to');
    const loaded = await this.repository.loadDailyReport(shopId, from, to);
    return {
      ...projectDailyReport(loaded.input),
      sourceCoverage: {
        complete: loaded.missingSources.length === 0,
        missing: loaded.missingSources,
        pendingSupplierClaims: loaded.pendingSupplierClaims,
        rejectedSupplierClaims: loaded.rejectedSupplierClaims,
      },
    };
  }
}
