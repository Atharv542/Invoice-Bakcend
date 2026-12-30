import { createHash, timingSafeEqual } from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { Company, Counter, Customer, Invoice } from './models.js';
import { billNumber, financialYear, vehicleKey, vehiclePattern } from './tax.js';
import { HttpError, parseCompany, parseInvoice, stateCodeOf } from './validate.js';

export const app = express();
app.use(cors());
app.use(express.json({ limit: '200kb' }));

const checkId = (id: unknown): string => {
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
    throw new HttpError(404, 'Invoice not found');
  }
  return id;
};

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Every route below needs the access key when API_KEY is set.
const digest = (value: string) => createHash('sha256').update(value).digest();

app.use('/api', (req, _res, next) => {
  const key = process.env.API_KEY;
  if (key && !timingSafeEqual(digest(req.get('x-api-key') ?? ''), digest(key))) {
    throw new HttpError(401, 'Wrong or missing access key');
  }
  next();
});

app.get('/api/company', async (_req, res) => {
  res.json(await Company.findOne());
});

app.put('/api/company', async (req, res) => {
  // The chosen first number applies to the financial year in which it is saved.
  const today = new Date().toISOString().slice(0, 10);
  const update = { ...parseCompany(req.body), gstStartYear: financialYear(today) };
  const company = await Company.findOneAndUpdate({}, update, {
    upsert: true,
    returnDocument: 'after',
  });
  res.json(company);
});

app.get('/api/invoices', async (_req, res) => {
  res.json(await Invoice.find().sort({ createdAt: -1 }));
});

app.get('/api/invoices/:id', async (req, res) => {
  const invoice = await Invoice.findById(checkId(req.params.id));
  if (!invoice) throw new HttpError(404, 'Invoice not found');
  res.json(invoice);
});

type CompanyDoc = { gstStartNumber?: number | null; gstStartYear?: string | null };

// Atomic, so two phones saving at the same moment still get different numbers.
async function nextNumber(type: 'simple' | 'gst', issueDate: string, company: CompanyDoc) {
  const year = financialYear(issueDate);
  const _id = `${type}-${year}`;
  const start = type === 'gst' && company.gstStartYear === year ? (company.gstStartNumber ?? 1) : 1;
  // Raises the counter to the chosen first number; it never goes down.
  await Counter.updateOne({ _id }, { $max: { seq: start - 1 } }, { upsert: true });
  const counter = await Counter.findOneAndUpdate(
    { _id },
    { $inc: { seq: 1 } },
    { returnDocument: 'after' },
  );
  return billNumber(type, year, counter!.seq);
}

app.post('/api/invoices', async (req, res) => {
  const company = await Company.findOne().lean();
  if (!company) throw new HttpError(400, 'Save your company details before creating an invoice');
  const companyState = stateCodeOf(company.taxId ?? '');
  const { convertedFromId, ...data } = parseInvoice(req.body, companyState);
  if (data.type === 'gst' && !companyState) {
    throw new HttpError(400, 'Add your GSTIN in My Company before making a GST invoice');
  }

  if (data.requestId) {
    const existing = await Invoice.findOne({ requestId: data.requestId });
    if (existing) return void res.status(200).json(existing);
  }

  // Reserve the simple bill first, so it cannot be converted twice.
  let source: { _id: unknown; number: string } | null = null;
  if (convertedFromId) {
    if (data.type !== 'gst') throw new HttpError(400, 'A bill can only be converted to a GST invoice');
    source = await Invoice.findOneAndUpdate(
      {
        _id: checkId(convertedFromId),
        type: { $ne: 'gst' },
        cancelled: { $ne: true },
        'convertedTo.id': { $exists: false },
      },
      { convertedTo: { id: 'pending', number: '' } },
    );
    if (!source) throw new HttpError(409, 'This bill is cancelled or already converted');
  }

  const { name, phone, email, address, taxId, pan, paymentDetails, currency } = company;
  const { bankHolder, bankName, accountNo, ifsc, declaration } = company;
  let invoice;
  try {
    invoice = await Invoice.create({
      ...data,
      number: await nextNumber(data.type, data.issueDate, company),
      company: {
        name, phone, email, address, taxId, pan, paymentDetails, currency,
        bankHolder, bankName, accountNo, ifsc, declaration,
      },
      convertedFrom: source ? { id: String(source._id), number: source.number } : undefined,
    });
  } catch (error) {
    if (source) await Invoice.updateOne({ _id: source._id }, { $unset: { convertedTo: 1 } });
    if ((error as { code?: number }).code === 11000) {
      throw new HttpError(409, 'This bill number is already used. Please try again.');
    }
    throw error;
  }
  if (source) {
    await Invoice.updateOne(
      { _id: source._id },
      { convertedTo: { id: String(invoice._id), number: invoice.number } },
    );
  }

  // Remember the customer. A failure here must not fail the saved bill.
  const { gstin, name: customerName, phone: customerPhone } = data.customer;
  await Customer.updateOne(
    gstin ? { gstin } : { name: customerName, phone: customerPhone },
    data.customer,
    { upsert: true },
  ).catch((error) => console.error(error));

  res.status(201).json(invoice);
});

// Edit a saved bill. Number, type, status and company details stay the same.
app.put('/api/invoices/:id', async (req, res) => {
  const invoice = await Invoice.findById(checkId(req.params.id));
  if (!invoice) throw new HttpError(404, 'Invoice not found');
  if (invoice.cancelled || invoice.convertedTo?.id) {
    throw new HttpError(409, 'A cancelled or converted bill cannot be edited');
  }
  const companyState = stateCodeOf(invoice.company?.taxId ?? '');
  const { convertedFromId: _from, requestId: _request, type: _type, ...data } = parseInvoice(
    { ...req.body, type: invoice.type },
    companyState,
  );
  if (financialYear(data.issueDate) !== financialYear(String(invoice.issueDate))) {
    throw new HttpError(400, 'The date must stay in the same financial year as the bill number');
  }
  invoice.set(data);
  await invoice.save();
  res.json(invoice);
});

app.get('/api/customers', async (_req, res) => {
  res.json(await Customer.find().sort({ name: 1 }));
});

app.get('/api/history', async (req, res) => {
  const key = vehicleKey(typeof req.query.vehicle === 'string' ? req.query.vehicle : '');
  if (key.length < 4 || key.length > 15) {
    throw new HttpError(400, 'Enter the full vehicle number');
  }
  res.json(
    await Invoice.find({ 'details.vehicleNo': vehiclePattern(key) }).sort({ issueDate: -1, createdAt: -1 }),
  );
});

app.patch('/api/invoices/:id/status', async (req, res) => {
  const status = req.body?.status;
  if (status !== 'paid' && status !== 'unpaid') {
    throw new HttpError(400, 'Status must be "paid" or "unpaid"');
  }
  const invoice = await Invoice.findOneAndUpdate(
    { _id: checkId(req.params.id), cancelled: { $ne: true } },
    { status },
    { returnDocument: 'after' },
  );
  if (!invoice) throw new HttpError(404, 'Invoice not found or cancelled');
  res.json(invoice);
});

// Bills are never deleted, so the number series has no gaps.
app.post('/api/invoices/:id/cancel', async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
  const invoice = await Invoice.findOneAndUpdate(
    { _id: checkId(req.params.id), cancelled: { $ne: true }, 'convertedTo.id': { $exists: false } },
    { cancelled: true, cancelReason: reason },
    { returnDocument: 'after' },
  );
  if (!invoice) throw new HttpError(409, 'This bill is already cancelled or converted');
  // Cancelling a converted GST invoice brings the simple bill back.
  const from = invoice.convertedFrom?.id;
  if (from) await Invoice.updateOne({ _id: from }, { $unset: { convertedTo: 1 } });
  res.json(invoice);
});

app.use((_req, res) => {
  res.status(404).json({ message: 'Not found' });
});

app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  const status = err.status ?? 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ message: status >= 500 ? 'Server error' : err.message });
});