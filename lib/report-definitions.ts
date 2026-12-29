/**
 * report-definitions.ts
 *
 * Static glossary of every term that appears on the Reports page.
 * Grouped by context so the modal can render section headers.
 * No API call needed — this is bundled at build time.
 */

export interface TermDefinition {
  term: string
  what: string        // plain-English explanation
  formula?: string    // calculation (optional — not every term has one)
  example: string     // concrete KES scenario
}

export interface DefinitionGroup {
  group: string
  terms: TermDefinition[]
}

export const REPORT_DEFINITIONS: DefinitionGroup[] = [
  {
    group: 'Revenue & Sales',
    terms: [
      {
        term: 'Total Sales',
        what: 'The number of completed sale transactions in the selected period. Each receipt or order counts as one sale regardless of how many items it contained.',
        example: 'You processed 47 sales on Monday. Total Sales = 47.',
      },
      {
        term: 'Total Sales Amount',
        what: 'The sum of every sale total in the period — the face value of all receipts before deducting any costs.',
        formula: 'Sum of all sale totals',
        example: 'You made 10 sales totalling KES 2,000 each. Total Sales Amount = KES 20,000.',
      },
      {
        term: 'Total Collected',
        what: 'Real cash and mobile-money that actually came into the business. Includes sale payments received plus any outstanding credit debts that customers paid off during the period.',
        formula: 'Total Sales Amount − Credit Issued + Credit Collected',
        example: 'You sold KES 50,000 worth of goods, issued KES 5,000 on credit, and collected KES 3,000 in old debt payments. Total Collected = KES 48,000.',
      },
      {
        term: 'Average Sale Value',
        what: 'The typical size of one transaction. Useful for spotting whether your cashiers are upselling or whether customers are buying in smaller baskets over time.',
        formula: 'Total Sales Amount ÷ Total Sales',
        example: 'KES 20,000 revenue across 10 sales. Average Sale Value = KES 2,000.',
      },
      {
        term: 'Discounts',
        what: 'The total value of price reductions granted to customers during the period. This is money you gave away — it reduces the revenue you could have earned.',
        formula: 'Sum of discount fields on all sales',
        example: 'You discounted 5 sales by KES 200 each. Discounts = KES 1,000.',
      },
      {
        term: 'Revenue by Source',
        what: 'Sales revenue split by the channel that generated it — POS (retail counter), Bar, Kitchen (KDS), Hospitality (restaurant/hotel), and Rentals. Only sources with actual revenue in the period are shown.',
        example: 'Your KES 80,000 total revenue came from POS (KES 60,000), Bar (KES 15,000) and Rentals (KES 5,000).',
      },
    ],
  },
  {
    group: 'Credit',
    terms: [
      {
        term: 'Credit Issued',
        what: 'The value of goods or services handed to customers who did not pay in full at the time of sale. The balance becomes a debt recorded on the customer\'s account.',
        example: 'A customer buys goods worth KES 3,000 and pays KES 1,000 now. Credit Issued = KES 2,000.',
      },
      {
        term: 'Credit Collected / Credit Recovered',
        what: 'Old credit debt that customers paid off during the period. This is real cash coming in, but it is not new revenue — it settles a debt from an earlier sale.',
        example: 'A customer who owed KES 2,000 from last week walks in and pays it. Credit Collected = KES 2,000.',
      },
    ],
  },
  {
    group: 'Cash Flow',
    terms: [
      {
        term: 'Net Cash Position',
        what: 'How much cash the business actually retained after paying for stock and operating expenses. A positive number means more cash came in than went out. A negative number means outgoings exceeded collections.',
        formula: 'Total Collected − Expenses − Stock Cash Out',
        example: 'You collected KES 50,000, paid KES 8,000 in expenses and KES 15,000 for stock. Net Cash = KES 27,000.',
      },
      {
        term: 'Stock Cash Out',
        what: 'Cash paid out to suppliers for stock during the period. This covers stock received and paid for on the spot, old payables you settled, and advance payments made.',
        example: 'You paid a supplier KES 20,000 for a delivery and cleared a KES 5,000 old debt. Stock Cash Out = KES 25,000.',
      },
      {
        term: 'Deposits Received',
        what: 'Prepayments collected from customers as store credit (not rental deposits). The cash arrives now, but no goods change hands yet — the customer draws it down on future purchases.',
        example: 'A regular customer tops up their account with KES 10,000. Deposits Received = KES 10,000.',
      },
      {
        term: 'Customer Deposits Held',
        what: 'The total prepayment balance sitting in customer accounts that has not yet been used. This is a liability — the business owes customers goods or refunds to this value.',
        example: 'Three customers have unused prepayments of KES 4,000, KES 2,500, and KES 1,500. Customer Deposits Held = KES 8,000.',
      },
    ],
  },
  {
    group: 'Expenses',
    terms: [
      {
        term: 'Expenses',
        what: 'Approved operating costs paid out during the period — things like rent, salaries, utilities, transport, and supplies. Only expenses with a payment date in the range are counted.',
        example: 'You paid KES 15,000 rent, KES 3,000 electricity, and KES 2,000 transport. Expenses = KES 20,000.',
      },
    ],
  },
  {
    group: 'Profitability',
    terms: [
      {
        term: 'COGS (Cost of Goods Sold)',
        what: 'The buying price of every item you sold during the period. Recorded at the time of each sale from the product\'s buying price. This is what the goods cost you — not what you sold them for.',
        formula: 'Sum of buying price × quantity for every item in every sale',
        example: 'You sold 100 items that cost you KES 150 each to stock. COGS = KES 15,000.',
      },
      {
        term: 'Gross Profit',
        what: 'Revenue remaining after subtracting the cost of the goods you sold. It measures how well your pricing covers your stock costs before any operating expenses.',
        formula: 'Total Sales Amount − COGS',
        example: 'Revenue KES 50,000, COGS KES 32,000. Gross Profit = KES 18,000.',
      },
      {
        term: 'Gross Margin',
        what: 'Gross Profit expressed as a percentage of revenue. Tells you how many cents of every shilling of revenue survive after paying for the goods themselves.',
        formula: '(Gross Profit ÷ Revenue) × 100',
        example: 'Gross Profit KES 18,000 on Revenue KES 50,000. Gross Margin = 36%.',
      },
      {
        term: 'Net Profit',
        what: 'What the business actually earned after paying for both the goods it sold and its operating expenses. The closest single number to "did the business make money this period?".',
        formula: 'Gross Profit − Expenses',
        example: 'Gross Profit KES 18,000, Expenses KES 8,000. Net Profit = KES 10,000.',
      },
      {
        term: 'Net Margin',
        what: 'Net Profit as a percentage of revenue. Shows the overall efficiency of the business — how much of every shilling of revenue becomes actual profit after all costs.',
        formula: '(Net Profit ÷ Revenue) × 100',
        example: 'Net Profit KES 10,000 on Revenue KES 50,000. Net Margin = 20%.',
      },
      {
        term: 'Est. Stock Profit',
        what: 'The theoretical profit if every item currently in stock were sold at its current selling price. This is an estimate — it assumes no spoilage, theft, or discounting.',
        formula: 'Sum of (Selling Price − Buying Price) × Stock for every product',
        example: '50 units in stock, each bought at KES 100 and priced at KES 150. Est. Stock Profit = KES 2,500.',
      },
    ],
  },
  {
    group: 'Stock Financial Position',
    terms: [
      {
        term: 'Stock Value',
        what: 'The retail value of all items currently in stock — what you would collect if you sold everything at its current selling price. Not the same as what the stock cost you.',
        formula: 'Sum of Selling Price × Stock for every product',
        example: '200 items at KES 500 average selling price. Stock Value = KES 100,000.',
      },
      {
        term: 'Invested This Period',
        what: 'Cash paid out for stock receipts that were marked as paid during the selected period. Represents how much capital you deployed into inventory.',
        example: 'You paid for two deliveries worth KES 12,000 and KES 8,000. Invested This Period = KES 20,000.',
      },
      {
        term: 'Owed to Suppliers',
        what: 'The total value of stock you have already received but not yet paid for. These are unpaid supplier invoices — a liability you need to settle.',
        example: 'You received goods on credit from three suppliers: KES 10,000, KES 7,000, KES 3,000 unpaid. Owed to Suppliers = KES 20,000.',
      },
      {
        term: 'Advances Out',
        what: 'Money paid to suppliers in advance before the goods have arrived. The supplier owes you a delivery — this is their debt to you until the stock lands.',
        example: 'You prepaid a supplier KES 15,000 for a shipment still on the way. Advances Out = KES 15,000.',
      },
      {
        term: 'Net Supplier Position',
        what: 'Your overall balance with suppliers. Positive means you owe more to suppliers than they owe you in goods. Negative means suppliers owe you more in undelivered goods than you owe them in unpaid invoices.',
        formula: 'Owed to Suppliers − Advances Out',
        example: 'You owe suppliers KES 20,000 but have prepaid KES 15,000. Net Supplier Position = KES 5,000 (you owe more).',
      },
    ],
  },
  {
    group: 'Inventory',
    terms: [
      {
        term: 'Products',
        what: 'The count of distinct products currently in your catalog that have at least one inventory record. Does not count variants of the same product separately.',
        example: 'You stock 120 different products. Products = 120.',
      },
      {
        term: 'Low Stock',
        what: 'Products whose current stock quantity has fallen below the low-stock threshold set on the product. The threshold defaults to 10 units if none has been configured.',
        example: 'You set a low-stock threshold of 5 on "Sugar 1kg". When stock drops to 4, it counts as Low Stock.',
      },
      {
        term: 'Out of Stock',
        what: 'Products with exactly zero units remaining. These cannot be sold and may be causing missed sales if customers ask for them.',
        example: 'You have 0 units of "Cooking Oil 1L" and "Bread". Out of Stock = 2.',
      },
    ],
  },
  {
    group: 'Payment Methods',
    terms: [
      {
        term: 'Collected (per method)',
        what: 'Total cash received through that specific payment channel during the period — before any outflows are deducted.',
        example: 'Customers paid KES 35,000 via M-Pesa and KES 15,000 in cash. M-Pesa Collected = KES 35,000.',
      },
      {
        term: 'Expenses (per method)',
        what: 'Operating expenses that were paid out using that specific payment channel. Deducted from the method\'s collected total to show the net position.',
        example: 'You paid KES 3,000 rent via M-Pesa. M-Pesa Expenses = KES 3,000.',
      },
      {
        term: 'Stock Out (per method)',
        what: 'Supplier payments made using that specific payment channel. Deducted from the method\'s collected total to show how much of that channel\'s cash remains after stock costs.',
        example: 'You paid a supplier KES 10,000 via bank transfer. Bank Transfer Stock Out = KES 10,000.',
      },
      {
        term: 'Net (per method)',
        what: 'What remains in that payment channel after deducting expenses and stock payments. This is the amount you should be able to account for or bank from that channel.',
        formula: 'Collected − Expenses − Stock Out',
        example: 'Cash Collected KES 15,000, Cash Expenses KES 2,000, Cash Stock Out KES 5,000. Net Cash = KES 8,000.',
      },
    ],
  },
  {
    group: 'Employee Breakdown',
    terms: [
      {
        term: 'Payment Collection by Employee',
        what: 'How much each staff member collected from customers during the period, broken down by payment method. Useful for shift reconciliation — each cashier should be able to account for their total.',
        example: 'Jane collected KES 12,000 Cash and KES 8,000 M-Pesa. Her total = KES 20,000.',
      },
      {
        term: 'Grand Total Collected',
        what: 'The sum of all employee collection totals. Should match Total Collected (minus credit payments which are attributed to whoever recorded them).',
        example: 'Jane collected KES 20,000, John KES 18,000. Grand Total = KES 38,000.',
      },
    ],
  },
  {
    group: 'Daily & Period Trend',
    terms: [
      {
        term: 'Daily Sales Trend',
        what: 'Revenue and transaction count for each calendar day in the selected period. Helps identify your busiest days, slow periods, and whether a promotion worked.',
        example: 'Monday KES 8,000 / 12 sales, Tuesday KES 4,500 / 7 sales. Tuesday was notably quieter.',
      },
      {
        term: 'Top Products',
        what: 'The ten best-selling products by revenue in the selected period. Shows which items are driving your income. Sorted from highest to lowest revenue.',
        example: '"Sodas 500ml" generated KES 12,000 across 240 units sold — your top earner for the month.',
      },
    ],
  },
]
