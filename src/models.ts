import { Schema, model } from 'mongoose';

const text = { type: String, trim: true, default: '' };
const requiredText = { type: String, trim: true, required: true };
const amount = { type: Number, required: true, min: 0 };

const companyFields = {
  name: text,
  phone: text,
  email: text,
  address: text,
  taxId: text,
  pan: text,
  paymentDetails: text,
  currency: { type: String, trim: true, default: '₹' },
  bankHolder: text,
  bankName: text,
  accountNo: text,
  ifsc: text,
  declaration: text,
};

export const Company = model(
  'Company',
  new Schema(
    { ...companyFields, gstStartNumber: { type: Number, default: 1 }, gstStartYear: text },
    { timestamps: true },
  ),
);

const customerFields = {
  name: requiredText,
  phone: text,
  email: text,
  address: text,
  gstin: text,
  stateCode: text,
};

// Saved automatically from invoices, so they can be picked again.
export const Customer = model('Customer', new Schema(customerFields, { timestamps: true }));

const itemSchema = new Schema(
  {
    kind: { type: String, enum: ['part', 'labour'], default: 'part' },
    description: requiredText,
    hsn: text,
    unit: text,
    taxRate: { type: Number, default: 0 },
    quantity: amount,
    price: amount,
    amount,
  },
  { _id: false },
);

const linkSchema = new Schema({ id: String, number: String }, { _id: false });

const taxSchema = new Schema(
  { kind: String, hsn: text, rate: Number, taxable: Number, cgst: Number, sgst: Number, igst: Number },
  { _id: false },
);

const invoiceSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    // Invoices made before this field existed are simple bills.
    type: { type: String, enum: ['simple', 'gst'], default: 'simple' },
    // Sent by the app so that a retried request cannot create a second bill.
    requestId: { type: String },
    issueDate: requiredText,
    dueDate: text,
    details: {
      ownerName: text,
      carModel: text,
      vehicleNo: text,
      kmsDriven: text,
      jobCardNo: text,
      serviceType: text,
      insuranceCo: text,
      insuranceType: text,
      paymentMethod: text,
    },
    // Copy of the company profile at creation time, so old invoices never change.
    company: new Schema(companyFields, { _id: false }),
    customer: customerFields,
    items: [itemSchema],
    subtotal: amount,
    discount: amount,
    taxRate: amount,
    taxAmount: amount,
    total: amount,
    taxType: { type: String, enum: ['cgst_sgst', 'igst'], default: 'cgst_sgst' },
    cgst: { type: Number, default: 0 },
    sgst: { type: Number, default: 0 },
    igst: { type: Number, default: 0 },
    taxSummary: [taxSchema],
    cancelled: { type: Boolean, default: false },
    cancelReason: text,
    convertedTo: linkSchema,
    convertedFrom: linkSchema,
    notes: text,
    status: { type: String, enum: ['unpaid', 'paid'], default: 'unpaid' },
  },
  { timestamps: true },
);

invoiceSchema.index(
  { requestId: 1 },
  { unique: true, partialFilterExpression: { requestId: { $type: 'string' } } },
);

export const Invoice = model('Invoice', invoiceSchema);

// Gives each invoice a unique running number, even with simultaneous requests.
export const Counter = model(
  'Counter',
  new Schema({ _id: { type: String, required: true }, seq: { type: Number, default: 0 } }),
);