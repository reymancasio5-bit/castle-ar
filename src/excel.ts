import {runProgress,readFileBytes,yieldToBrowser,type ReportProgress} from './operation-progress.ts';
import {portfolioTotals, propertyAmounts, systemStatus} from './domain.ts';
import {bankReport} from './bank-details.ts';
import type { Snapshot } from './types.ts';
import type { ImportCell, ImportSheet } from './import.ts';

interface SpreadsheetCell { v?: unknown; w?: string; f?: string; t?: string; z?: string }
interface Worksheet { [address: string]: SpreadsheetCell | string | unknown }
interface Workbook { SheetNames: string[]; Sheets: Record<string, Worksheet> }
interface SheetJS {
  read(data: ArrayBuffer, options: Record<string, unknown>): Workbook;
  writeFile(workbook: Workbook, filename: string): void;
  SSF: { is_date(format: string): boolean };
  utils: {
    decode_range(range: string): { s: { r: number; c: number }; e: { r: number; c: number } };
    encode_cell(cell: { r: number; c: number }): string;
    json_to_sheet(rows: Record<string, unknown>[]): Worksheet;
    aoa_to_sheet(rows: unknown[][]): Worksheet;
    book_new(): Workbook;
    book_append_sheet(workbook: Workbook, worksheet: Worksheet, name: string): void;
  };
}
declare global { interface Window { XLSX?: SheetJS } }
const MAX_FILE_BYTES = 10 * 1024 * 1024;
export function downloadAssistantWorkbook(rows:string[][],filename:string){
 const xlsx=getSheetJS(),workbook=xlsx.utils.book_new();
 // Values remain string cells; model text is never installed as spreadsheet formulas.
 xlsx.utils.book_append_sheet(workbook,xlsx.utils.aoa_to_sheet(rows),'AI Report');
 xlsx.writeFile(workbook,filename+'.xlsx');
}

function getSheetJS(): SheetJS {
  if (typeof window === 'undefined' || !window.XLSX) throw new Error('Excel support is still loading. Please try again in a moment.');
  return window.XLSX;
}

export function readSpreadsheet(file:File,onProgress?:ReportProgress):Promise<ImportSheet[]> {
 return runProgress(file.name,report=>readSpreadsheetMeasured(file,report),onProgress);
}
async function readSpreadsheetMeasured(file:File,report:ReportProgress):Promise<ImportSheet[]> {
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) throw new Error('Choose an .xlsx, .xls, or .csv file.');
  if (file.size > MAX_FILE_BYTES) throw new Error('This file exceeds 10 MB. Save a smaller workbook and try again.');
  if (file.size === 0) throw new Error('This file is empty.');
  const xlsx = getSheetJS();
  let workbook: Workbook;
  try {
    const bytes=await readFileBytes(file,report);
    report({label:'Opening Workbook'});await yieldToBrowser();
    workbook = xlsx.read(bytes, { raw: true, cellFormula: true, cellHTML: false, cellNF: true, cellDates: true, sheetRows: 10001 });
  } catch {
    throw new Error('Unable to read this workbook. Make sure it is a valid spreadsheet and remove password protection before importing.');
  }
  if (!workbook.SheetNames.length) throw new Error('No worksheets were found in this file.');
  const sheets:ImportSheet[]=[];
  for(const name of workbook.SheetNames) {
    const worksheet = workbook.Sheets[name];
    const fullRef = worksheet?.['!fullref'] ?? worksheet?.['!ref'];
    if (typeof fullRef !== 'string') {sheets.push({ name, rows: [] });continue;}
    const range = xlsx.utils.decode_range(fullRef);
    if (range.e.r >= 10000) {sheets.push({ name, rows: [], error: 'This worksheet exceeds 10,000 rows. Split it into smaller files.' });continue;}
    if ((range.e.r + 1) * (range.e.c + 1) > 500000) {sheets.push({ name, rows: [], error: 'This worksheet is too wide. Remove unused columns and try again.' });continue;}
    const rows: ImportCell[][] = [];
    for (let r = 0; r <= range.e.r; r++) {
      if(r%250===0){report({label:'Reading Worksheet: '+name,completed:r,total:range.e.r+1,unit:'rows'});await yieldToBrowser();}
      const cells: ImportCell[] = [];
      for (let c = 0; c <= range.e.c; c++) {
        const cell = worksheet[xlsx.utils.encode_cell({ r, c })] as SpreadsheetCell | undefined;
        cells.push({
          value: cell?.v ?? null, formatted: cell?.w, formula: cell?.f,
          error: cell?.t === 'e' ? cell.w ?? 'Invalid cell' : undefined,
          isDate: cell?.t === 'd' || (cell?.z ? xlsx.SSF.is_date(cell.z) : false), format: cell?.z,
        });
      }
      rows.push(cells);
    }
    report({label:'Reading Worksheet: '+name,completed:rows.length,total:range.e.r+1,unit:'rows'});
    sheets.push({ name, rows });
  }
  return sheets;
}

export function createExportSheets(snapshot: Snapshot, monthId: string) {
  const month = snapshot.months.find(month => month.id === monthId);
  if (!month) throw new Error('The selected month is no longer available.');
  const records: Record<string, unknown>[] = [];
  const arProperties = month.properties.filter(property => !property.bundleOnly);
  const totals = portfolioTotals(arProperties);
  const bundleRecords = month.properties.filter(property => property.bundleOnly).flatMap(property => property.payments.map(payment => ({Month:month.label,Property:property.name,Manager:property.manager,'Received By':payment.receivedBy==='owner'?'Owner':'Castle','Airbnb payment':payment.amountCents === null ? null : payment.amountCents / 100,'Payout date':payment.payoutDate,'Bundle amount':payment.bundleCents === null ? null : payment.bundleCents / 100,'Bank Details':payment.bankDetails ?? '', 'Bank date':payment.bankDate,'Bank amount':payment.bankCents === null ? null : payment.bankCents / 100,'System check':systemStatus(payment),'Verified by Daisy':payment.verifiedByDaisy})));
  arProperties.forEach(property => {
    const firstRecord = records.length;
    const {difference, payToLandlord, airbnbReturned} = propertyAmounts(property);
    const base = { Month: month.label, Property: property.name, Manager: property.manager, Total: property.totalCents / 100, 'Accounts receivable': Math.max(0, difference) / 100 };
    let airbnbIndex = 0;
    if (!property.payments.length) records.push({ ...base, 'Payment type': '', 'Received By':'', 'Payment amount': null, 'Payout date': '', 'Bundled payment': null, 'Bank Details': '', 'Bank date': '', 'Bank amount': null, 'Verified by Daisy': false });
    property.payments.forEach(payment => {
      const label = payment.type === 'Airbnb' ? `Airbnb ${++airbnbIndex}` : payment.type;
      records.push({ ...base, 'Payment type': label, 'Received By':payment.receivedBy==='owner'?'Owner':'Castle', 'Payment amount': payment.amountCents === null ? null : payment.amountCents / 100, 'Payout date': payment.payoutDate, 'Bundled payment': payment.bundleCents === null ? null : payment.bundleCents / 100, 'Bank Details': payment.bankDetails??'', 'Bank date': payment.bankDate, 'Bank amount': payment.bankCents === null ? null : payment.bankCents / 100, 'Verified by Daisy': payment.verifiedByDaisy });
    });
    // Show each listing's payout and credit once, keeping the optional landlord column in place.
    if (totals.payToLandlord) records[firstRecord]['Pay To Landlord'] = payToLandlord ? payToLandlord / 100 : null;
    if (totals.airbnbReturned) records[firstRecord]['Airbnb Returned To Landlord'] = airbnbReturned / 100;
    records[firstRecord].Overpaid = Math.max(0, -difference) / 100;
  });
  const summary: unknown[][] = [
    ['Castle Monthly AR', month.label], ['Properties', arProperties.length],
    ['Total expected', totals.total / 100], ['Payments recorded', totals.received / 100],
    ['Accounts receivable', totals.outstanding / 100], ['Overpaid', totals.excess / 100],
    ['Airbnb returned to landlords', totals.airbnbReturned / 100],
    ['Kept after Airbnb returns', (totals.received - totals.airbnbReturned) / 100],
    ['Snapshot updated', snapshot.updatedAt], ['Source spreadsheet', snapshot.spreadsheetUrl],
    ['Airbnb returns', 'Pay To Landlord includes Airbnb Returned To Landlord. Count the return only once.'],
    ['Overpayment policy', 'Payments recorded are gross receipts. Overpaid excludes returned Airbnb excess.'],
    ['Note', 'Amounts use the source spreadsheet’s currency. Property totals and bundle amounts can repeat across rows. Use this summary for portfolio totals.'],
  ];
  return { month, records, summary, bundleRecords };
}

export function exportWorkbook(snapshot: Snapshot, monthId: string): void {
  const xlsx = getSheetJS();
  const { month, records, summary, bundleRecords } = createExportSheets(snapshot, monthId);
  const workbook = xlsx.utils.book_new();
  const bundles = xlsx.utils.json_to_sheet(bundleRecords);
  bundles['!cols'] = Array.from({length:11}, () => ({wch:22}));
  xlsx.utils.book_append_sheet(workbook, bundles, 'Bundle Matching');
  const details = xlsx.utils.json_to_sheet(records);
  const summarySheet = xlsx.utils.aoa_to_sheet(summary);
  details['!cols'] = [{ wch: 22 }, { wch: 32 }, { wch: 24 }, { wch: 18 }, { wch: 22 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 20 }, {wch:20}, {wch:20}, {wch:20}, {wch:32}, {wch:20}];
  summarySheet['!cols'] = [{ wch: 32 }, { wch: 85 }];
  for (const [address, cell] of Object.entries(details)) {
    if (!address.startsWith('!') && typeof cell === 'object' && cell !== null && 't' in cell && cell.t === 'n') (cell as SpreadsheetCell).z = '#,##0.00;[Red](#,##0.00)';
  }
  for (const row of [3, 4, 5, 6, 7, 8]) {
    const cell = summarySheet[`B${row}`] as SpreadsheetCell | undefined;
    if (cell) cell.z = '#,##0.00;[Red](#,##0.00)';
  }
  xlsx.utils.book_append_sheet(workbook, details, 'Payments');
  xlsx.utils.book_append_sheet(workbook, summarySheet, 'Summary');
  xlsx.writeFile(workbook, `Castle-AR-${month.month.replace(/[^a-zA-Z0-9-]/g, '-')}.xlsx`);
}

export function exportBankWorkbook(snapshot:Snapshot,monthId:string,selected:string[]|null):void {
 const month=snapshot.months.find(m=>m.id===monthId);if(!month)throw new Error('The selected month is no longer available.');
 const report=bankReport(month,selected);if(!report.records.length)throw new Error('No payment records match the selected banks.');
 const xlsx=getSheetJS(),book=xlsx.utils.book_new();
 const summary=xlsx.utils.aoa_to_sheet([
  ['Castle ? Bank Payment Report'],['Reporting Month',month.label],['Banks',selected===null?'All Banks':selected.join(', ')],
  ['Generated',new Date().toISOString()],[],['Bank','Properties','Payment Records','Recorded Payments'],
  ...report.summary.map(row=>[row.Bank,row.Properties,row.Payments,row['Recorded Payments']]),
  ['Total','',report.records.length,report.total],[],
  ['Report Notes'],['Recorded Payments are the imported payment amounts, grouped by destination bank.'],
  ['Payout bundles and property outstanding balances are not summed in this report.'],
  ['Not Specified means no bank account has been recorded for that payment.'],
  ['Amounts use the source spreadsheet currency. Bank Received Amounts are shown as entered, not allocated.']
 ]);
 summary['!cols']=[{wch:32},{wch:24},{wch:24},{wch:24}];
 summary['!merges']=[{s:{r:0,c:0},e:{r:0,c:3}},...[1,2,3].map(r=>({s:{r,c:1},e:{r,c:3}})),...[0,1,2,3,4].map(i=>({s:{r:report.summary.length+9+i,c:0},e:{r:report.summary.length+9+i,c:3}}))];
 for(let r=7;r<=7+report.summary.length;r++){const cell=summary['D'+r] as SpreadsheetCell|undefined;if(cell)cell.z='#,##0.00;[Red](#,##0.00)';}
 const details=xlsx.utils.json_to_sheet(report.records);
 details['!cols']=[{wch:24},{wch:42},{wch:24},{wch:15},{wch:16},{wch:20},{wch:22},{wch:24},{wch:20}];
 details['!autofilter']={ref:'A1:I'+(report.records.length+1)};
 for(let r=2;r<=report.records.length+1;r++)for(const c of ['F','H']){const cell=details[c+r] as SpreadsheetCell|undefined;if(cell)cell.z='#,##0.00;[Red](#,##0.00)';}
 xlsx.utils.book_append_sheet(book,summary,'Bank Summary');xlsx.utils.book_append_sheet(book,details,'Payment Records');
 xlsx.writeFile(book,'Castle-Bank-Report-'+month.month.replace(/[^a-zA-Z0-9-]/g,'-')+'.xlsx');
}
