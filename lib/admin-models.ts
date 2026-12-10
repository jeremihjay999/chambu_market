import mongoose from 'mongoose'
import { connectAdminDB } from './db'
import { DEFAULT_FEATURES } from './features'

const tenantSchema = new mongoose.Schema(
  {
    subdomain:         { type: String, required: true, unique: true, lowercase: true, trim: true },
    mongoUri:          { type: String, required: true },   // primary (SRV)
    mongoUriFallback:  { type: String, default: '' },      // fallback (standard)
    shopName:          { type: String, default: '' },
    isActive:          { type: Boolean, default: true },
    clusterId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Cluster', default: null },
    features:          { type: mongoose.Schema.Types.Mixed, default: () => ({ ...DEFAULT_FEATURES }) },
    paymentNotification: {
      enabled: { type: Boolean, default: false },
      paymentUrl: { type: String, default: '' },
      message: { type: String, default: '' },
      daysOverdue: { type: Number, default: 0 },
    },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: 'tenants', strict: false }
)

const clusterSchema = new mongoose.Schema(
  {
    name:         { type: String, required: true },
    uri1:         { type: String, default: '' },   // primary connection URI
    uri2:         { type: String, default: '' },   // fallback connection URI
    maxTenants:   { type: Number, default: 5 },
    tenantCount:  { type: Number, default: 0 },
    isActive:     { type: Boolean, default: true },
    createdAt:    { type: Date, default: Date.now },
  },
  { collection: 'clusters', strict: false }
)

// Email-to-Tenant mapping for fast login lookups
const userEmailIndexSchema = new mongoose.Schema(
  {
    email:      { type: String, required: true, lowercase: true, trim: true },
    tenantId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    userType:   { type: String, enum: ['user', 'staff'], required: true },
    userId:     { type: String, required: true }, // ID in the tenant DB
    isActive:   { type: Boolean, default: true },
    lastSync:   { type: Date, default: Date.now },
  },
  { 
    collection: 'user_email_index',
    timestamps: true 
  }
)

// Compound index for fast email lookups
userEmailIndexSchema.index({ email: 1, isActive: 1 })
userEmailIndexSchema.index({ tenantId: 1 })

// Quotation share registry — maps a public share token to the tenant DB that
// holds the quotation. The public /q/[token] view uses this to resolve which
// tenant connection to open (it has no auth/JWT to tell it).
const quotationShareSchema = new mongoose.Schema(
  {
    shareToken:       { type: String, required: true, unique: true, index: true },
    userId:           { type: String, required: true },        // owner id in the tenant DB
    quotationId:      { type: String, required: true },        // quotation _id in the tenant DB
    mongoUri:         { type: String, default: '' },           // '' = default MONGODB_URI DB
    mongoUriFallback: { type: String, default: '' },
    createdAt:        { type: Date, default: Date.now },
  },
  { collection: 'quotation_shares' }
)

// ─── Shop API Keys ────────────────────────────────────────────────────────────
// Sale receipt share registry — same pattern as quotation shares.
// Maps a public receipt token to the tenant DB that holds the sale.
// The public /r/[token] route uses this to look up the sale without auth.
const saleShareSchema = new mongoose.Schema(
  {
    shareToken:       { type: String, required: true, unique: true, index: true },
    userId:           { type: String, required: true },
    saleId:           { type: String, required: true },
    mongoUri:         { type: String, default: '' },
    mongoUriFallback: { type: String, default: '' },
    createdAt:        { type: Date, default: Date.now },
  },
  { collection: 'sale_shares' }
)

// ─── SaaS Billing ─────────────────────────────────────────────────────────────

// Subscription packages — defines what customers can subscribe to.
const billingPackageSchema = new mongoose.Schema(
  {
    name:         { type: String, required: true, trim: true },
    description:  { type: String, default: '' },
    amountKes:    { type: Number, required: true },   // amount in KES (whole shillings)
    billingType:  { type: String, enum: ['one_time', 'monthly'], required: true },
    isActive:     { type: Boolean, default: true },
    createdAt:    { type: Date, default: Date.now },
    updatedAt:    { type: Date, default: Date.now },
  },
  { collection: 'billing_packages' }
)

// One billing subscription per tenant customer.
const billingSubscriptionSchema = new mongoose.Schema(
  {
    tenantId:        { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    packageId:       { type: mongoose.Schema.Types.ObjectId, ref: 'BillingPackage', required: true },
    billingType:     { type: String, enum: ['one_time', 'monthly'], required: true },
    amountKes:       { type: Number, required: true },   // copied from package at time of creation (may differ if package changes)
    // For monthly: the calendar day (1–28) on which billing recurs each month.
    billingDay:      { type: Number, default: null },
    // The date of the first payment due (and the template for recurring dates).
    firstPaymentDate: { type: Date, required: true },
    // For monthly: the next date a payment is due. Null for one-time after payment.
    nextPaymentDate: { type: Date, default: null },
    // Last date a payment was successfully confirmed.
    lastPaidDate:    { type: Date, default: null },
    // active | pending | overdue | cancelled | completed (one-time paid)
    status:          { type: String, enum: ['active', 'pending', 'overdue', 'cancelled', 'completed'], default: 'pending' },
    notes:           { type: String, default: '' },
    createdAt:       { type: Date, default: Date.now },
    updatedAt:       { type: Date, default: Date.now },
  },
  { collection: 'billing_subscriptions' }
)
billingSubscriptionSchema.index({ tenantId: 1, status: 1 })
billingSubscriptionSchema.index({ nextPaymentDate: 1, status: 1 })

// One payment request per billing period (or per one-time charge).
// The payToken is the public URL token: /pay/[payToken]
const paymentRequestSchema = new mongoose.Schema(
  {
    subscriptionId: { type: mongoose.Schema.Types.ObjectId, ref: 'BillingSubscription', required: true, index: true },
    tenantId:       { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    amountKes:      { type: Number, required: true },
    description:    { type: String, default: '' },
    // For monthly: "YYYY-MM" string identifying the billing period. Null for one-time.
    billingPeriod:  { type: String, default: null },
    dueDate:        { type: Date, required: true },
    // Public URL token — random base64url, used at /pay/[payToken]
    payToken:       { type: String, required: true, unique: true, index: true },
    // pending | paid | expired | cancelled
    status:         { type: String, enum: ['pending', 'paid', 'expired', 'cancelled'], default: 'pending' },
    // Set when this request is successfully paid
    paidAt:         { type: Date, default: null },
    // Whether a payment reminder email has been sent for this request
    reminderSentAt: { type: Date, default: null },
    createdAt:      { type: Date, default: Date.now },
    updatedAt:      { type: Date, default: Date.now },
  },
  { collection: 'payment_requests' }
)
paymentRequestSchema.index({ subscriptionId: 1, billingPeriod: 1 })
paymentRequestSchema.index({ tenantId: 1, status: 1 })

// One record per Paystack transaction attempt against a payment request.
// Multiple failed attempts are allowed; only one 'success' record per request.
const paymentTransactionSchema = new mongoose.Schema(
  {
    paymentRequestId:   { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentRequest', required: true, index: true },
    subscriptionId:     { type: mongoose.Schema.Types.ObjectId, ref: 'BillingSubscription', required: true },
    tenantId:           { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    // The Paystack transaction reference — unique, used for idempotency checks
    paystackReference:  { type: String, required: true },
    channel:            { type: String, default: '' },   // mpesa | card | mobile_money | pesalink
    amountKes:          { type: Number, required: true },
    // initiated | pending | success | failed
    status:             { type: String, enum: ['initiated', 'pending', 'success', 'failed'], default: 'initiated' },
    // Raw Paystack gateway response stored for reconciliation
    gatewayResponse:    { type: mongoose.Schema.Types.Mixed, default: null },
    // Phone number used (for M-PESA)
    phone:              { type: String, default: '' },
    // Email used for Paystack transaction
    email:              { type: String, default: '' },
    paidAt:             { type: Date, default: null },
    createdAt:          { type: Date, default: Date.now },
    updatedAt:          { type: Date, default: Date.now },
  },
  { collection: 'payment_transactions' }
)
paymentTransactionSchema.index({ paystackReference: 1 }, { unique: true })
paymentTransactionSchema.index({ paymentRequestId: 1, status: 1 })

export async function getAdminModels() {
  const conn = await connectAdminDB()
  // Always re-register to pick up schema changes (safe — Mongoose deduplicates internally
  // when the same schema instance is passed again, so this doesn't create duplicate models)
  if (conn.models.Cluster) delete conn.models.Cluster
  if (conn.models.Tenant)  delete conn.models.Tenant
  const Tenant  = conn.model('Tenant',  tenantSchema)
  const Cluster = conn.model('Cluster', clusterSchema)
  const UserEmailIndex     = conn.models.UserEmailIndex     || conn.model('UserEmailIndex',     userEmailIndexSchema)
  const QuotationShare     = conn.models.QuotationShare     || conn.model('QuotationShare',     quotationShareSchema)
  const SaleShare          = conn.models.SaleShare          || conn.model('SaleShare',          saleShareSchema)
  const BillingPackage     = conn.models.BillingPackage     || conn.model('BillingPackage',     billingPackageSchema)
  const BillingSubscription = conn.models.BillingSubscription || conn.model('BillingSubscription', billingSubscriptionSchema)
  const PaymentRequest     = conn.models.PaymentRequest     || conn.model('PaymentRequest',     paymentRequestSchema)
  const PaymentTransaction = conn.models.PaymentTransaction || conn.model('PaymentTransaction', paymentTransactionSchema)
  return {
    Tenant, Cluster, UserEmailIndex, QuotationShare, SaleShare,
    BillingPackage, BillingSubscription, PaymentRequest, PaymentTransaction,
  }
}
