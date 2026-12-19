import {Check} from 'lucide-react';

/** Progress only. Navigation stays in the footer so no step can bypass validation. */
export default function ImportSteps({labels, current}:{labels:readonly string[]; current:number}) {
  return <ol className="import-steps" aria-label="Import Progress">
    {labels.map((label,index)=>{
      const step=index+1;
      const done=step<current;
      return <li key={label} className={done?'import-step-done':step===current?'import-step-current':''}
        aria-current={step===current?'step':undefined}>
        <span aria-hidden="true">{done?<Check size={15} strokeWidth={2.5}/>:step}</span>
        {done&&<span className="sr-only">Completed. </span>}{label}
      </li>;
    })}
  </ol>;
}
