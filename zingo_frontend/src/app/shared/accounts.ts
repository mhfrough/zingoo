/**
 * accounts.ts - what an account code means, in plain words: "1000" is "Cash & Bank", an asset: the money in hand and
 * in the bank. Used wherever a code is shown (trial balance, ledger lines, balance sheet, chart of accounts).
 */

/** the code series of the chart: the first digit says what kind of account it is */
export const ACCOUNT_SERIES: { from: string; group: string; meaning: string }[] = [
  { from: '1', group: 'Assets', meaning: 'What the company owns or is owed: cash, stock, receivables, advances paid' },
  { from: '2', group: 'Liabilities', meaning: 'What the company owes: suppliers, manufacturers, taxes, loans, advances received' },
  { from: '3', group: 'Equity', meaning: "The owners' money in the business" },
  { from: '4', group: 'Income', meaning: 'Money earned: sales and other income' },
  { from: '5', group: 'Cost of sales and direct costs', meaning: 'The cost of the goods sold, logistics, bank charges, FX and taxes' },
  { from: '6', group: 'Operating expenses', meaning: 'Running costs: salaries, rent, marketing, utilities ...' },
];

/** plain-words meaning of the accounts the chart starts with */
const MEANING: Record<string, string> = {
  '1000': 'Money in hand and in the bank accounts',
  '1100': 'Money customers and distributors owe for goods or services already invoiced',
  '1200': 'Goods in the warehouse, at their estimated cost',
  '1210': 'Goods held by distributors (consignment), at cost, until they are sold',
  '1300': 'Machines, furniture, vehicles and other things used for years',
  '1400': 'Costs paid in advance (rent, insurance) not yet used up',
  '1450': 'Advances paid to manufacturers before their goods arrive',
  '1500': 'Foreign-currency amounts in transit between accounts',
  '2000': 'Bills from suppliers still to pay',
  '2050': 'Production costs recorded before the supplier bill arrives',
  '2100': 'What Zen Foods owes manufacturers for goods received',
  '2150': 'Money customers paid before receiving goods',
  '2160': 'Credit owed to distributors (returns, accepted claims)',
  '2200': 'Export logistics costs still to pay',
  '2300': 'Loans from partners and investors',
  '2400': 'Sales tax collected, owed to the government',
  '2410': 'Withholding tax deducted, owed to the government',
  '3000': "The owners' capital in the business",
  '3100': 'Balancing entry for opening balances',
  '4000': 'Sales to local distributors and customers',
  '4010': 'Sales taken back, credit notes and allowances (reduces sales)',
  '4100': 'Sales to international buyers',
  '4200': 'Income that is not from selling goods',
  '4300': 'Gains when exchange rates move in our favour',
  '5000': 'What the goods that were sold cost',
  '5100': 'Freight, insurance and customs on exports',
  '5150': 'Fees charged by banks',
  '5200': 'Losses when exchange rates move against us',
  '5300': 'Income tax and other taxes on the business',
  '5400': 'The yearly wear of fixed assets',
};

/** "1000 · Cash & Bank" */
export const accountLabel = (code: string, name: string) => `${code} · ${name}`;

/** the series a code belongs to (by its first digit) */
export const seriesOf = (code: string) => ACCOUNT_SERIES.find((s) => code.startsWith(s.from)) ?? null;

/** what the account is for, in plain words: its own meaning, else the meaning of its series */
export function accountMeaning(code: string, name: string): string {
  if (MEANING[code]) return MEANING[code];
  if (name.startsWith('Expense · ')) return `Spending on ${name.slice(10).toLowerCase()}`;
  if (name.startsWith('Income · ')) return `Income from ${name.slice(9).toLowerCase()}`;
  return seriesOf(code)?.meaning ?? '';
}

/** "Assets · Money in hand and in the bank accounts" (shown under or beside a code) */
export const accountHint = (code: string, name: string) => [seriesOf(code)?.group, accountMeaning(code, name)].filter(Boolean).join(' · ');
