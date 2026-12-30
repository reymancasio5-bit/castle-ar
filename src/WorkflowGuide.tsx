import {ClipboardCheck, FileSpreadsheet, Landmark, MessageSquare, ReceiptText, Search} from 'lucide-react';
import './WorkflowGuide.css';

const tasks = [
  {icon: Search, title: 'Find A Property', hint: 'Choose a month, then search by name or amount.'},
  {icon: ReceiptText, title: 'Add Payment', hint: 'Enter the property’s share or use the outstanding amount.'},
  {icon: FileSpreadsheet, title: 'Import Excel / CSV', hint: 'Use the template. Leave unchanged amounts blank.'},
  {icon: Landmark, title: 'Import Bank Statement', hint: 'Include Property and Reporting Month for automatic RBC matches.'},
  {icon: ClipboardCheck, title: 'Review', hint: 'Check the bank details before selecting Verified By Daisy.'},
  {icon: MessageSquare, title: 'Follow-Ups', hint: 'Log owner contact and the next step.'},
];

export default function WorkflowGuide() {
  return <ul className="workflow-guide">
    {tasks.map(({icon: Icon, title, hint}) => <li key={title}>
      <Icon size={18} aria-hidden="true"/>
      <div><h3>{title}</h3><p>{hint}</p></div>
    </li>)}
  </ul>;
}
