import { motion } from "framer-motion";
import { Building2, Check, Laptop, MessageCircleQuestion, Users } from "lucide-react";
import { Skeleton } from "../components/ui";
import type { Scenario } from "../lib/api";

const DIFF: Record<string, string> = { gentle: "Gentle", realistic: "Realistic", tough: "Tough" };

export function ScenarioGrid({ scenarios, selected, onSelect }: { scenarios: Scenario[] | null; selected: Scenario | null; onSelect: (s: Scenario) => void }) {
  return (
    <div className="scenario-grid" role="radiogroup" aria-label="Scenarios">
      {!scenarios
        ? [0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} h={150} r={22} />)
        : scenarios.map((s) => (
            <button
              key={s.id}
              role="radio"
              aria-checked={selected?.id === s.id}
              className={`scenario card ${selected?.id === s.id ? "selected" : ""} ${s.isScam ? "" : "scenario-safe"} ${s.mode === "advice" ? "scenario-advice" : ""}`}
              onClick={() => onSelect(s)}
            >
              <div className="spread">
                <span className="scenario-icon">
                  {s.mode === "advice" ? <MessageCircleQuestion size={17} /> : s.claimKind === "family" ? <Users size={17} /> : s.id === "tech-support" ? <Laptop size={17} /> : <Building2 size={17} />}
                </span>
                <span className={`pill ${s.mode === "advice" ? "pill-halo" : s.isScam ? "" : "pill-sage"}`}>{s.mode === "advice" ? "Second opinion" : s.isScam ? DIFF[s.difficulty] : "Not a scam"}</span>
              </div>
              <div className="scenario-title serif">{s.title}</div>
              <div className="scenario-sum dim">{s.summary}</div>
              <div className="scenario-persona mono muted">{s.mode === "advice" ? "Earshot listens · you describe the call" : `Caller · ${s.persona}`}</div>
              {selected?.id === s.id && (
                <motion.span className="scenario-check" layoutId="scenario-check">
                  <Check size={14} />
                </motion.span>
              )}
            </button>
          ))}
    </div>
  );
}
