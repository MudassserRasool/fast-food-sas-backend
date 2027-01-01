import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';

export interface ReceiptPdfItem {
  name: string;
  quantity: number;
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

@Injectable()
export class PdfKitReceiptAdapter implements ReceiptPdfAdapter {
  async generate(data: ReceiptPdfData): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const document = new PDFDocument({ size: 'A4', margin: 48 });
      const chunks: Buffer[] = [];
      document.on('data', (chunk: Buffer) => chunks.push(chunk));
      document.on('error', reject);
      document.on('end', () => resolve(Buffer.concat(chunks)));

      if (data.logo) {
        try {
          document.image(data.logo, 48, 42, { fit: [72, 72] });
          document.moveDown(4);
        } catch {
          document.y = 48;
        }
      }
      document.fontSize(20).text(data.shopName, { continued: false });
      document.fontSize(9).fillColor('#555555');
      document.text(data.ownerName);
      if (data.shopPhone) document.text(data.shopPhone);
      if (data.shopAddress) document.text(data.shopAddress);
      document.moveDown();
      document.fillColor('#000000').fontSize(16).text('Order receipt');
      document.fontSize(10);
      document.text(`Order: ${data.orderNumber}`);
      document.text(`Date: ${data.createdAt.toISOString()}`);
      document.text(`Customer: ${data.customerName} · ${data.customerPhone}`);
      if (data.address) document.text(`Address: ${data.address}`);
      document.moveDown();
      document.font('Helvetica-Bold');
      const itemColumn = { x: 48, width: 245 };
      const quantityColumn = { x: 300, width: 38 };
      const unitPriceColumn = { x: 348, width: 95 };
      const totalColumn = { x: 448, width: 99 };
      const headerY = document.y;
      document.text('Item', itemColumn.x, headerY, {
        width: itemColumn.width,
      });
      document.text('Qty', quantityColumn.x, headerY, {
        width: quantityColumn.width,
        align: 'right',
      });
      document.text('Unit price', unitPriceColumn.x, headerY, {
        width: unitPriceColumn.width,
        align: 'right',
      });
      document.text('Total', totalColumn.x, headerY, {
        width: totalColumn.width,
        align: 'right',
      });
      document.y = headerY + document.currentLineHeight();
      document.x = itemColumn.x;
      document.font('Helvetica');
      for (const item of data.items) {
        const rowY = document.y;
        document.text(item.name, itemColumn.x, rowY, {
          width: itemColumn.width,
        });
        const itemBottomY = document.y;
        document.text(String(item.quantity), quantityColumn.x, rowY, {
          width: quantityColumn.width,
          align: 'right',
        });
        document.text(
          formatMoney(item.unitPriceMinor),
          unitPriceColumn.x,
          rowY,
          {
            width: unitPriceColumn.width,
            align: 'right',
          },
        );
        document.text(
          formatMoney(item.lineTotalMinor),
          totalColumn.x,
          rowY,
          {
            width: totalColumn.width,
            align: 'right',
          },
        );
        document.y = Math.max(
          itemBottomY,
          rowY + document.currentLineHeight(),
        );
        document.x = itemColumn.x;
      }
      document.moveDown();
      document.text(`Subtotal: ${formatMoney(data.subtotalMinor)}`, {
        align: 'right',
      });
      document
        .font('Helvetica-Bold')
        .text(`Total: ${formatMoney(data.totalMinor)}`, { align: 'right' });
      document.font('Helvetica').moveDown();
      document.text(`Payment: ${data.paymentMethod} (${data.paymentStatus})`);
      document.text(`Order status: ${data.status}`);
      document.text(`Estimated preparation: ${data.estimatedMinutes} minutes`);
      document.text(`Receipt revision: ${data.revision}`);
      document.end();
    });
  }
}

function formatMoney(minor: number) {
  return `PKR ${(minor / 100).toFixed(2)}`;
}
