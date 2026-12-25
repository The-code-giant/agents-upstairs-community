import { useState } from "react";
import { compareSamplePeriod, sampleDraft } from "../../server/team/companyDraft";
const periods = {
  partial: { label: "March 1–10 · 410 visits", march: 410, complete: false },
  missing: { label: "March missing", march: null, complete: false },
  whole: { label: "March 1–31 · 1,120 visits", march: 1120, complete: true },
  corrected: {
    label: "Corrected March · 1,090 visits",
    march: 1090,
    complete: true,
  },
};
type Period = keyof typeof periods;
export function JuniperPractice() {
  const [attempt, reset] = useState(0);
  return (
    <details className="juniperTry">
      <summary>Try a website audit with Ashil</summary>
      <div className="juniperFrame">
        <div className="juniperArt">
          <strong>Juniper Studio</strong>
          <small>Scripted practice · No AI runs</small>
        </div>
        <section>
          <Exercise key={attempt} />
          <button className="btn" onClick={() => reset((x) => x + 1)}>
            Reset practice
          </button>
        </section>
      </div>
    </details>
  );
}
function Exercise() {
  const [step, advance] = useState(0);
  const [month, choose] = useState<Period>("partial");
  const [zero, baseline] = useState(false);
  const [changed, revise] = useState(false);
  const source = periods[month];
  function invalidate() {
    if (step >= 3) {
      advance(2);
      revise(true);
    }
  }
  const february = zero ? 0 : 1000;
  const report =
    step >= 3 && source.complete && source.march !== null
      ? compareSamplePeriod({
          ...sampleDraft.sample!,
          february,
          march: source.march,
        })
      : null;
  return (
    <>
      <small>Practice only · Nothing is saved or sent</small>
      {step === 0 ? (
        <>
          <h3>Who should check traffic?</h3>
          <p>Compare two months of visits and review the website design.</p>
          <button className="btn" onClick={() => advance(1)}>
            Ask Ashil who should check traffic
          </button>
        </>
      ) : (
        <>
          <p>
            <b>Ashil · Manager</b>
            <br />
            Maya Chen handles traffic analysis. Sam can verify the dates while
            Leo Park checks the design.
          </p>
          {step === 1 ? (
            <button className="btn" onClick={() => advance(2)}>
              Delegate the practice audit
            </button>
          ) : (
            <>
              <p>
                <b>Leo · Design</b> The pricing link says “Plans”. Try a clearer
                label.
              </p>
              <p>
                <b>Sam · Source check</b> February is complete.{" "}
                {step === 2
                  ? "Maya needs permission to see the March figures."
                  : "Maya can review this sample."}
              </p>
              <label>
                March report
                <select
                  value={month}
                  onChange={(e) => {
                    choose(e.target.value as Period);
                    invalidate();
                  }}
                >
                  {Object.entries(periods).map(([key, p]) => (
                    <option key={key} value={key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                February visits
                <select
                  value={february}
                  onChange={(e) => {
                    baseline(e.target.value === "0");
                    invalidate();
                  }}
                >
                  <option value={1000}>1,000</option>
                  <option value={0}>0</option>
                </select>
              </label>
              <div aria-live="polite">
                {changed && (
                  <p>
                    Ashil requested a correction. The source changed and the
                    earlier review has expired.
                  </p>
                )}
                {step === 2 ? (
                  <button
                    className="btn"
                    onClick={() => {
                      advance(3);
                      revise(false);
                    }}
                  >
                    Share this sample with Maya
                  </button>
                ) : !report ? (
                  <p>
                    <b>Maya</b>{" "}
                    {source.march === null
                      ? "March is missing."
                      : "March is incomplete."}{" "}
                    Choose a complete month above and share it again.
                  </p>
                ) : (
                  <>
                    <p>
                      <b>Sam</b> Both full months verified.
                    </p>
                    <p>
                      <b>Maya · Traffic</b>
                      <br />
                      {report.comparable
                        ? "(" +
                          report.current +
                          " − " +
                          report.baseline +
                          ") ÷ " +
                          report.baseline +
                          " × 100 = " +
                          report.percentChange +
                          "%"
                        : report.summary}
                    </p>
                    <p>
                      <b>Ashil · Internal summary</b>{" "}
                      {report.comparable
                        ? "Visits increased by " +
                          report.percentChange +
                          "%. The numbers alone cannot explain why."
                        : "February had no visits. Leave out a percentage change."}{" "}
                      Test a clearer pricing link.
                    </p>
                    {step === 3 ? (
                      <button className="btn" onClick={() => advance(4)}>
                        Accept internal findings
                      </button>
                    ) : (
                      <>
                        <p>
                          Practice review accepted. No changes to your office.
                        </p>
                        {step === 4 ? (
                          <button className="btn" onClick={() => advance(5)}>
                            Preview a reusable lesson
                          </button>
                        ) : (
                          <p>
                            <b>Lesson draft</b> Compare complete periods and
                            check for a nonzero baseline before reporting
                            percentage changes.
                          </p>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
