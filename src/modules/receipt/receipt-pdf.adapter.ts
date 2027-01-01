import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { PaymentMethod } from '../order/order.constants';

export interface ReceiptPdfItem {
  name: string;
  quantity: number;
  unit?: string;
  unitPriceMinor: number;
  lineTotalMinor: number;
}

export interface ReceiptPdfData {
  shopName: string;
  ownerName: string;
  shopPhone: string | null;
  shopAddress: string | null;
  logo: Buffer | null;
  orderNumber: string;
  createdAt: Date;
  customerName: string;
  customerPhone: string;
  address: string | null;
  items: ReceiptPdfItem[];
  subtotalMinor: number;
  totalMinor: number;
  paymentMethod: string;
  paymentStatus: string;
  status: string;
  estimatedMinutes: number;
  revision: number;
}

export abstract class ReceiptPdfAdapter {
  abstract generate(data: ReceiptPdfData): Promise<Buffer>;
}

const MARGIN = 44;
const COLORS = {
  ink: '#192A25',
  muted: '#52665D',
  accent: '#214C3B',
  rule: '#D7E2DC',
  panel: '#F0F5F1',
  white: '#FFFFFF',
};
const receiptDate = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});
const receiptAmount = new Intl.NumberFormat('en-PK', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const paymentLabels: Partial<Record<string, string>> = {
  [PaymentMethod.CashOnDelivery]: 'Cash on delivery',
  [PaymentMethod.Online]: 'Online payment',
};

@Injectable()
export class PdfKitReceiptAdapter implements ReceiptPdfAdapter {
  async generate(data: ReceiptPdfData): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const document = new PDFDocument({
        size: 'A4',
        margin: MARGIN,
        info: { Title: `Order receipt ${data.orderNumber}` },
      });
      const chunks: Buffer[] = [];
      document.on('data', (chunk: Buffer) => chunks.push(chunk));
      document.on('error', reject);
      document.on('end', () => resolve(Buffer.concat(chunks)));

      renderReceipt(document, data);
      document.end();
    });
  }
}

function renderReceipt(document: PDFKit.PDFDocument, data: ReceiptPdfData) {
  const right = document.page.width - MARGIN;
  const width = right - MARGIN;
  const bottom = document.page.height - 82;
  const itemSize = 11;
  const caption = { size: 9, bold: true, color: COLORS.muted };
  let page = 1;

  function write(
    value: string,
    x: number,
    y: number,
    width: number,
    {
      size = 11,
      bold = false,
      color = COLORS.ink,
      align = 'left',
    }: {
      size?: number;
      bold?: boolean;
      color?: string;
      align?: 'left' | 'right';
    } = {},
  ) {
    document
      .font(bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(size)
      .fillColor(color)
      .text(value, x, y, { width, align, lineGap: 2 });
    return document.y;
  }

  function rule(y: number) {
    document
      .moveTo(MARGIN, y)
      .lineTo(right, y)
      .lineWidth(0.7)
      .stroke(COLORS.rule);
  }

  function footer() {
    const y = document.page.height - 67;
    rule(y);
    write(
      `Receipt revision ${data.revision}`,
      MARGIN,
      y + 8,
      width / 2,
      caption,
    );
    write(`Page ${page}`, MARGIN + width / 2, y + 8, width / 2, {
      ...caption,
      align: 'right',
    });
  }

  function nextPage() {
    footer();
    document.addPage();
    page += 1;
    return (
      write(`Order receipt / ${data.orderNumber}`, MARGIN, MARGIN, width, {
        size: 13,
        bold: true,
        color: COLORS.accent,
      }) + 14
    );
  }

  const headerY = MARGIN + 15;
  const logoSize = 48;
  let shopX = MARGIN;
  if (data.logo) {
    try {
      document.image(data.logo, MARGIN, headerY, {
        fit: [logoSize, logoSize],
        align: 'center',
        valign: 'center',
      });
      shopX += logoSize + 12;
    } catch {
      // An unreadable logo can be omitted from the receipt.
    }
  }

  document.rect(MARGIN, MARGIN, width, 3).fill(COLORS.accent);
  const receiptHeadingX = right - 190;
  const shopWidth = receiptHeadingX - shopX - 18;
  let shopBottom = write(clean(data.shopName), shopX, headerY, shopWidth, {
    size: 18,
    bold: true,
  });
  for (const value of [data.ownerName, data.shopPhone]) {
    if (value) {
      shopBottom = write(clean(value), shopX, shopBottom + 2, shopWidth, {
        size: 10,
        color: COLORS.muted,
      });
    }
  }

  const rightAligned = { align: 'right' } as const;
  const headingWidth = right - receiptHeadingX;
  const headingBottom = write(
    'Order receipt',
    receiptHeadingX,
    headerY,
    headingWidth,
    {
      ...rightAligned,
      size: 25,
      bold: true,
      color: COLORS.accent,
    },
  );
  const orderBottom = write(
    data.orderNumber,
    receiptHeadingX,
    headingBottom + 3,
    headingWidth,
    {
      ...rightAligned,
      bold: true,
    },
  );
  const dateBottom = write(
    `${receiptDate.format(data.createdAt)} UTC`,
    receiptHeadingX,
    orderBottom + 2,
    headingWidth,
    {
      ...rightAligned,
      size: 10,
      color: COLORS.muted,
    },
  );
  let headerBottom = Math.max(shopBottom, dateBottom, headerY + logoSize);
  if (data.shopAddress) {
    headerBottom = write(
      clean(data.shopAddress),
      shopX,
      headerBottom + 3,
      right - shopX,
      { size: 10, color: COLORS.muted },
    );
  }
  headerBottom += 16;
  rule(headerBottom);

  const detailsWidth = (width - 24) / 2;
  const customer = clean(data.customerName);
  const address = clean(data.address ?? '');
  const bodyText = { width: detailsWidth, lineGap: 2 };
  const customerHeight = document
    .font('Helvetica-Bold')
    .fontSize(11)
    .heightOfString(customer, bodyText);
  const addressHeight = document
    .font('Helvetica')
    .heightOfString(address, bodyText);
  let detailsY = headerBottom + 16;
  if (detailsY + 34 + Math.max(customerHeight, addressHeight) > bottom) {
    detailsY = nextPage();
  }
  const customerY =
    write('CUSTOMER', MARGIN, detailsY, detailsWidth, caption) + 4;
  const phoneY = write(customer, MARGIN, customerY, detailsWidth, {
    bold: true,
  });
  let detailsBottom = write(
    clean(data.customerPhone),
    MARGIN,
    phoneY + 2,
    detailsWidth,
  );
  if (address) {
    const addressX = right - detailsWidth;
    const addressY =
      write('ADDRESS', addressX, detailsY, detailsWidth, caption) + 4;
    detailsBottom = Math.max(
      detailsBottom,
      write(address, addressX, addressY, detailsWidth),
    );
  }

  const quantityWidth = 44;
  const unitPriceWidth = 110;
  const lineTotalWidth = 124;
  const columnWidths = [
    width - quantityWidth - unitPriceWidth - lineTotalWidth,
    quantityWidth,
    unitPriceWidth,
    lineTotalWidth,
  ];
  const inset = 12;
  const tableHeaderHeight = 29;
  function tableRow(values: string[], y: number, heading = false) {
    let x = MARGIN;
    values.forEach((value, index) => {
      const columnWidth = columnWidths[index];
      write(value, x + inset, y, columnWidth - 2 * inset, {
        size: heading ? 10 : itemSize,
        bold: heading || index === 3,
        color: heading ? COLORS.white : COLORS.ink,
        align: index === 0 ? 'left' : 'right',
      });
      x += columnWidth;
    });
  }

  function tableHeader(y: number) {
    document
      .roundedRect(MARGIN, y, width, tableHeaderHeight, 4)
      .fill(COLORS.accent);
    tableRow(['Item', 'Qty', 'Unit price', 'Total'], y + 8, true);
    return y + tableHeaderHeight;
  }

  let y = detailsBottom + 20;
  for (const [index, item] of data.items.entries()) {
    const itemName = clean(item.name);
    document.font('Helvetica').fontSize(itemSize);
    const itemHeight = document.heightOfString(itemName, {
      width: columnWidths[0] - 2 * inset,
      lineGap: 2,
    });
    const rowHeight = Math.max(31, itemHeight + 16);

    if (index === 0) {
      if (y + tableHeaderHeight + rowHeight > bottom) y = nextPage();
      y = tableHeader(y);
    } else if (y + rowHeight > bottom) {
      y = tableHeader(nextPage());
    }
    if (index % 2 === 1) {
      document.rect(MARGIN, y, width, rowHeight).fill(COLORS.panel);
    }
    tableRow(
      [
        itemName,
        item.unit === 'kg' || item.unit === 'liter'
          ? String(item.quantity / 1000) + (item.unit === 'kg' ? ' kg' : ' L')
          : String(item.quantity),
        formatMoney(item.unitPriceMinor) +
          (item.unit === 'kg' ? '/kg' : item.unit === 'liter' ? '/L' : ''),
        formatMoney(item.lineTotalMinor),
      ],
      y + 8,
    );
    y += rowHeight;
    rule(y);
  }

  const summaryHeight = 68;
  if (y + 20 + summaryHeight > bottom) y = nextPage();
  else y += 20;

  const totalsWidth = 208;
  const totalsX = right - totalsWidth;
  const totalLabelWidth = 48;
  const totalAmountX = totalsX + inset + totalLabelWidth;
  const totalAmountWidth = right - inset - totalAmountX;
  const paymentDetails = [
    [
      'Payment',
      `${paymentLabels[data.paymentMethod] ?? statusLabel(data.paymentMethod)} (${statusLabel(data.paymentStatus)})`,
    ],
    ['Order status', statusLabel(data.status)],
    ['Est. preparation', `${data.estimatedMinutes} min`],
  ];
  paymentDetails.forEach(([label, value], index) => {
    const lineY = y + 12 + index * 20;
    write(label, MARGIN, lineY, 94, { size: 10, color: COLORS.muted });
    write(value, MARGIN + 94, lineY, totalsX - MARGIN - 108, {
      size: 10,
      bold: true,
    });
  });

  document
    .roundedRect(totalsX, y, totalsWidth, summaryHeight, 5)
    .fill(COLORS.panel);
  document
    .moveTo(totalsX + inset, y + 32)
    .lineTo(right - inset, y + 32)
    .lineWidth(0.7)
    .stroke(COLORS.rule);
  write('Subtotal', totalsX + inset, y + 11, totalLabelWidth, {
    color: COLORS.muted,
  });
  write(
    formatMoney(data.subtotalMinor),
    totalAmountX,
    y + 11,
    totalAmountWidth,
    rightAligned,
  );
  write('Total', totalsX + inset, y + 43, totalLabelWidth, {
    size: 14,
    bold: true,
    color: COLORS.accent,
  });
  write(formatMoney(data.totalMinor), totalAmountX, y + 42, totalAmountWidth, {
    ...rightAligned,
    size: 15,
    bold: true,
    color: COLORS.accent,
  });
  footer();
}

function clean(value: string) {
  return value.replace(/\s+/g, ' ').trim();
}

function formatMoney(minor: number) {
  return `PKR ${receiptAmount.format(minor / 100)}`;
}

function statusLabel(value: string) {
  return value.replace(/_/g, ' ').replace(/^./, (first) => first.toUpperCase());
}
