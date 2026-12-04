'use client';

import { useEffect, useRef, useState } from 'react';
import { get, post, put } from '../../lib/api';
import { fmtDate, fmtMonth } from '../../lib/format';
import { parseMoney } from '../../lib/money';
import type { GoalWithPlan, HousePlan, HouseScenario, HouseSimulation, LoanSummary, RateInfo } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { useGoalForm } from '../../components/goal-form';
import {
  Chip, Columns, Empty, ErrorCard, GoalCard, Group, Loading, PageHeader, Row, Section, Segmented, optional, useLoad, useMoney,
} from '../../components/ui';

interface HouseData { plan: HousePlan; simulation: HouseSimulation | null; scenarios: HouseScenario[]; cdi: RateInfo | null; goal: GoalWithPlan | null; goals: GoalWithPlan[]; maxSim: HouseSimulation | null }

/** "11,5" or "11.5" -> 0.115 as a decimal string without float noise. */
function pctToDecimal(input: string): string | null {
  const n = Number(input.replace(',', '.'));
  if (!input.trim() || !Number.isFinite(n) || n < 0 || n > 50) return null;
  return (n / 100).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}
const decimalToPct = (d: string): string => String(Math.round(Number(d) * 10000) / 100).replace('.', ',');
const tryMoney = (s: string): number | null => { try { return parseMoney(s); } catch { return null; } };

function LoanCard({ title, loan, chosen, incomeShare, maxShare }: { title: string; loan: LoanSummary; chosen: boolean; incomeShare: number | null; maxShare: number }) {
  const m = useMoney();
  const t = useT();
  return (
    <div className="card">
      <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <h2>{title}</h2>{chosen && <Chip tone="good">{t('money.your_choice')}</Chip>}
      </div>
      <div className="stat"><div className="label">{t('money.first_installment')}</div><div className="value">{m.money(loan.first_installment_minor)}</div></div>
      {chosen && incomeShare !== null && (
        <p className={`small ${incomeShare > maxShare ? 'bad' : 'muted'}`}>{t('money.pct_of_income', { percent: Math.round(incomeShare * 100) })}</p>
      )}
      <div className="stats">
        <div><div className="label">{t('money.last_installment')}</div><div className="value">{m.short(loan.last_installment_minor)}</div></div>
        <div><div className="label">{t('money.total_interest')}</div><div className="value">{m.short(loan.total_interest_minor)}</div></div>
      </div>
    </div>
  );
}

function Simulator({ data, onSaved }: { data: HouseData; onSaved: () => void }) {
  const m = useMoney();
  const t = useT();
  const { toast } = useApp();
  const { plan, scenarios, goal } = data;
  const startPrice = plan.price_minor ?? scenarios[0]?.max_price_minor ?? 0;
  const [price, setPrice] = useState(startPrice ? m.input(startPrice) : '');
  const [month, setMonth] = useState(plan.purchase_month ?? goal?.target_month ?? '');
  const [system, setSystem] = useState<'sac' | 'price'>(plan.amortization);
  const [rate, setRate] = useState(decimalToPct(plan.loan_rate_year));
  const [years, setYears] = useState(String(plan.loan_years));
  const [income, setIncome] = useState(plan.gross_income_minor ? m.input(plan.gross_income_minor) : '');
  const [useFgts, setUseFgts] = useState(!!plan.use_fgts);
  const [sim, setSim] = useState<HouseSimulation | null>(data.simulation);
  const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);

  const priceMinor = price.trim() ? tryMoney(price) : 0;
  const incomeMinor = income.trim() ? tryMoney(income) : null;
  const rateDec = pctToDecimal(rate);
  const yearsN = Number(years);
  const valid = priceMinor !== null && priceMinor >= 0 && (income.trim() === '' || incomeMinor !== null) && rateDec !== null
    && Number.isInteger(yearsN) && yearsN >= 1 && yearsN <= 35 && /^\d{4}-\d{2}$/.test(month);

  const body = valid ? {
    price_minor: priceMinor, purchase_month: month, amortization: system, loan_rate_year: rateDec, loan_years: yearsN,
    gross_income_minor: incomeMinor, use_fgts: useFgts ? 1 : 0,
  } : null;
  const key = JSON.stringify(body);

  useEffect(() => {
    const mine = ++seq.current; // also cancels any in-flight request when the input is no longer valid
    if (!body) return;
    const timer = setTimeout(() => {
      post<{ simulation: HouseSimulation | null }>('/api/house/simulate', body)
        .then((r) => { if (mine === seq.current) { setSim(r.simulation); setErr(null); } })
        .catch((e: unknown) => { if (mine === seq.current) setErr(e instanceof Error ? e.message : t('money.err_simulate')); });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, t]);

  async function save(): Promise<void> {
    if (!body) return;
    try { await put('/api/house', body); toast(t('money.house_plan_saved')); onSaved(); } catch (e) { toast(e instanceof Error ? e.message : t('money.err_save'), 'bad'); }
  }

  const maxShare = Number(plan.max_income_share);
  return (
    <>
      <div className="card">
        <label className="field"><span>{t('money.house_price')}</span>
          <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="400.000,00" /></label>
        <label className="field"><span>{t('money.purchase_month')}</span>
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <Segmented value={system} onChange={setSystem} options={[{ value: 'sac', label: 'SAC' }, { value: 'price', label: 'Price' }]} />
        <label className="field"><span>{t('money.loan_rate')}</span>
          <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></label>
        <label className="field"><span>{t('money.loan_term')}</span>
          <input inputMode="numeric" value={years} onChange={(e) => setYears(e.target.value)} /></label>
        <label className="field"><span>{t('money.gross_income')}</span>
          <input inputMode="decimal" value={income} onChange={(e) => setIncome(e.target.value)} placeholder="12.000,00" /></label>
        <label className="field row"><span>{t('money.use_fgts')}</span>
          <input type="checkbox" className="check" checked={useFgts} onChange={(e) => setUseFgts(e.target.checked)} /></label>
        {!valid && <p className="small bad">{t('money.check_numbers')}</p>}
        {err && <p className="small bad">{err}</p>}
        <div className="actions"><button className="secondary small" disabled={!valid} onClick={save}>{t('money.save_plan')}</button></div>
      </div>

      {sim && (
        <>
          <div className="card">
            <h2>{sim.ok ? t('money.fits_rules') : t('money.not_there_yet')}</h2>
            {sim.problems.map((p) => <p key={p} className="small bad">{p}</p>)}
            <Group>
              <Row title={t('money.fund_at_purchase')} sub={fmtMonth(sim.purchase_month)} value={m.money(sim.fund_at_purchase_minor)} />
              <Row title={useFgts ? t('money.fgts_at_purchase') : t('money.fgts_at_purchase_unused')} sub={t('money.fgts_grown')} value={m.money(sim.fgts_at_purchase_minor)} />
              <Row title={t('money.closing_costs')} sub={t('money.taxes_registry')} value={`− ${m.money(sim.closing_costs_minor)}`} />
              <Row title={t('money.down_payment')} sub={t('money.pct_of_price', { percent: Math.round(sim.down_share * 100) })} value={m.money(sim.down_payment_minor)} />
              <Row title={t('money.loan')} sub={t('money.months_n', { n: sim.months })} value={m.money(sim.loan_minor)} />
            </Group>
          </div>
          <Columns>
            <LoanCard title={t('money.sac')} loan={sim.sac} chosen={system === 'sac'} incomeShare={system === 'sac' ? sim.income_share : null} maxShare={maxShare} />
            <LoanCard title={t('money.price_table')} loan={sim.price} chosen={system === 'price'} incomeShare={system === 'price' ? sim.income_share : null} maxShare={maxShare} />
          </Columns>
          <p className="muted small">{t('money.sac_price_note')}</p>
        </>
      )}
    </>
  );
}

function CdiLine({ goal, cdi, onRefreshed }: { goal: GoalWithPlan; cdi: RateInfo | null; onRefreshed: () => void }) {
  const { toast } = useApp();
  const t = useT();
  const p = goal.plan;
  const monthly = (Number(p.monthly_return_used ?? goal.monthly_return) * 100).toFixed(2).replace('.', ',');
  let text: string;
  if (p.rate_source === 'cdi' && cdi) {
    text = t('money.cdi_line', { percent: Math.round(Number(goal.cdi_percent) * 100), monthly, tax: goal.tax_mode === 'exempt' ? t('money.tax_exempt_short') : t('money.after_tax'), date: fmtDate(cdi.date, { day: 'numeric', month: 'short' }) });
  } else if (p.rate_source === 'cdi_unavailable') {
    text = t('money.cdi_unavailable', { monthly });
  } else {
    text = t('money.fixed_estimate', { monthly });
  }
  return (
    <p className="group-foot">
      {text}{' '}
      <button className="ghost" onClick={async () => {
        try { await post('/api/rates/refresh', {}); onRefreshed(); } catch (e) { toast(e instanceof Error ? e.message : t('money.err_refresh'), 'bad'); }
      }}>{t('money.refresh')}</button>
    </p>
  );
}

function Fgts({ plan, onSaved }: { plan: HousePlan; onSaved: () => void }) {
  const m = useMoney();
  const t = useT();
  const { openForm, toast } = useApp();
  const edit = (): void => openForm({
    title: 'FGTS',
    intro: t('money.fgts_intro'),
    fields: [
      { name: 'balance', label: t('money.balance_today'), value: m.input(plan.fgts_balance_minor), inputMode: 'decimal', required: true },
      { name: 'monthly', label: t('money.fgts_monthly_label'), value: m.input(plan.fgts_monthly_minor), inputMode: 'decimal' },
    ],
    onSubmit: async (v) => {
      await put('/api/house', {
        fgts_balance_minor: parseMoney(v.balance), fgts_monthly_minor: str(v.monthly) ? parseMoney(v.monthly) : 0,
      });
      toast(t('money.fgts_updated'));
      onSaved();
    },
  });
  return (
    <Group>
      <Row icon="money" color="var(--blue)" title={t('money.fgts_balance')} sub={plan.fgts_balance_date ? t('money.as_of', { date: fmtDate(plan.fgts_balance_date, { day: 'numeric', month: 'short', year: 'numeric' }) }) : t('money.not_set_yet')}
        value={m.money(plan.fgts_balance_minor)} onClick={edit} />
      <Row title={t('money.monthly_deposit')} sub={t('money.paid_by_employer')} value={m.money(plan.fgts_monthly_minor)} onClick={edit} />
    </Group>
  );
}

function Scenarios({ scenarios, plan }: { scenarios: HouseScenario[]; plan: HousePlan }) {
  const m = useMoney();
  const t = useT();
  if (scenarios.length === 0) return <Empty>{t('money.scenarios_empty')}</Empty>;
  return (
    <div className="card">
      <div className="table-wrap">
        <table className="plan">
          <thead><tr><th>{t('money.col_buy_in')}</th><th>{t('money.down_payment')}</th><th>{t('money.col_highest_price')}</th><th>{t('money.col_first_installment')}</th></tr></thead>
          <tbody>
            {scenarios.map((s) => (
              <tr key={s.purchase_month}>
                <td>{fmtMonth(s.purchase_month)}</td>
                <td>{m.short(s.down_payment_minor)}</td>
                <td>{s.max_price_minor === null ? <span className="muted">{t('money.add_income')}</span> : m.short(s.max_price_minor)}</td>
                <td>{s.first_installment_minor === null ? '—' : m.short(s.first_installment_minor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">{t('money.scenarios_note', { system: plan.amortization === 'sac' ? 'SAC' : 'Price' })}</p>
    </div>
  );
}

export default function HousePage() {
  const m = useMoney();
  const t = useT();
  const { data, error, reload } = useLoad<HouseData>(async () => {
    const [house, goals] = await Promise.all([
      get<Omit<HouseData, 'goal'>>('/api/house'),
      get<{ goals: GoalWithPlan[] }>('/api/goals'),
    ]);
    const goal = (house.plan.goal_id ? goals.goals.find((g) => g.id === house.plan.goal_id) : null) ?? goals.goals.find((g) => g.status === 'active') ?? null;
    // "What you can buy" shows the numbers at the highest affordable price, not at the saved price.
    const top = house.scenarios[0];
    const maxSim = top?.max_price_minor
      ? (await optional(post<{ simulation: HouseSimulation | null }>('/api/house/simulate', { price_minor: top.max_price_minor, purchase_month: top.purchase_month })))?.simulation ?? null
      : null;
    return { ...house, goal, goals: goals.goals.filter((g) => g.status === 'active' || g.id === goal?.id), maxSim };
  });
  const goalForm = useGoalForm((created) => {
    // A goal made from this page becomes the house goal.
    if (created) put('/api/house', { goal_id: created.id }).then(reload, reload); else reload();
  });

  const header = <PageHeader title={t('money.house')} subtitle={t('money.house_sub')} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const { plan, goal, goals, scenarios, cdi, maxSim } = data;
  const first = scenarios[0];

  return (
    <>
      {header}
      <Group>
        <Row icon="house" color="var(--blue)" title={t('money.flats_for_sale')} sub={t('money.flats_for_sale_sub')} href="/house/listings" />
      </Group>
      <Columns>
        <div>
          {goal ? (
            <>
              <GoalCard goal={goal} compact onChanged={reload}
                extraStat={plan.fgts_balance_minor > 0 ? { label: 'FGTS', value: m.short(plan.fgts_balance_minor) } : undefined} />
              {(goals.length > 1 || goal.status !== 'active') && (
                <label className="field"><span>{t('money.house_goal')}</span>
                  <select value={goal.id} onChange={(e) => { put('/api/house', { goal_id: e.target.value }).then(reload, reload); }}>
                    {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select></label>
              )}
              <CdiLine goal={goal} cdi={cdi} onRefreshed={reload} />
            </>
          ) : (
            <div className="card">
              <h2>{t('money.start_fund')}</h2>
              <p className="muted small">{t('money.start_fund_hint')}</p>
              <div className="actions"><button onClick={() => goalForm()}>{t('money.create_goal')}</button></div>
            </div>
          )}
          <Section title="FGTS" />
          <Fgts plan={plan} onSaved={reload} />
        </div>
        <div>
          <Section title={t('money.what_you_can_buy')} />
          <div className="card">
            {first?.max_price_minor != null && maxSim ? (
              <>
                <div className="hero-label">{t('money.highest_price_in', { month: fmtMonth(first.purchase_month) })}</div>
                <div className="hero-amount">{m.short(first.max_price_minor)}</div>
                <Group>
                  <Row title={t('money.fund')} value={m.short(maxSim.fund_at_purchase_minor)} />
                  {!!plan.use_fgts && <Row title="FGTS" value={`+ ${m.short(maxSim.fgts_at_purchase_minor)}`} />}
                  <Row title={t('money.closing_costs')} value={`− ${m.short(maxSim.closing_costs_minor)}`} />
                  <Row title={t('money.down_payment')} value={m.short(maxSim.down_payment_minor)} />
                  <Row title={t('money.first_installment_sys', { system: plan.amortization === 'sac' ? 'SAC' : 'Price' })} value={m.short(first.first_installment_minor)} />
                </Group>
                <p className="muted small">{t('money.within_rules')}</p>
              </>
            ) : (
              <p className="muted small">{t('money.add_income_hint')}</p>
            )}
          </div>
        </div>
      </Columns>

      <Section title={t('money.simulator')} />
      <Simulator key={plan.updated_at ?? 'new'} data={data} onSaved={reload} />

      <Section title={t('money.if_you_wait')} />
      <Scenarios scenarios={scenarios} plan={plan} />
    </>
  );
}
