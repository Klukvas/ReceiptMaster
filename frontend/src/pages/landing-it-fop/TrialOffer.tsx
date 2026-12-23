import { Link } from "react-router-dom";
import { trial } from "./content";

/** The trial offer with its conditions right next to it. Rendered only while billing is on. */
export function TrialOffer() {
  return (
    <section id="trial" className="tool-card" aria-labelledby="it-fop-trial">
      <h2 id="it-fop-trial">
        {trial.title}
      </h2>
      <ul className="list-disc pl-5">
        {trial.conditions.map((condition) => (
          <li key={condition}>{condition}</li>
        ))}
      </ul>
      <p>
        <Link className="tool-action inline-block" to="?auth=register&plan=start">
          {trial.cta}
        </Link>
      </p>
    </section>
  );
}
