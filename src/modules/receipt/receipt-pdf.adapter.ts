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
      document.text('Item', 48, document.y, { continued: true, width: 245 });
      document.text('Qty', { continued: true, width: 42, align: 'right' });
      document.text('Unit price', {
        continued: true,
        width: 90,
        align: 'right',
      });
      document.text('Total', { width: 75, align: 'right' });
      document.font('Helvetica');
      for (const item of data.items) {
        document.text(item.name, 48, document.y, {
          continued: true,
          width: 245,
        });
        document.text(String(item.quantity), {
          continued: true,
          width: 42,
          align: 'right',
        });
        document.text(formatMoney(item.unitPriceMinor), {
          continued: true,
          width: 90,
          align: 'right',
        });
        document.text(formatMoney(item.lineTotalMinor), {
          width: 75,
          align: 'right',
        });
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
