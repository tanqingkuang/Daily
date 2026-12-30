const ReviewView = (() => {
function chart(canvas,{ points, name, labels, type = "line" }) {
  const blue = "#2875ce", teal = "#008578";
  const peak = points.reduce((max, day) => Math.max(max, day.percent ?? 0), 0);
  const percentMax = [5, 10, 20, 40, 60, 80].find(limit => peak <= limit + 1e-9) ?? 100;
  const ticks = { count: 5, autoSkip: false };
  const reviewChart = new Chart(canvas, {
    type,
    data: {
      labels: points.map(p => p.date),
      datasets: labels ? labels.map((label, i) => ({
        label, data: points.map(p => p.values[i]), borderColor: i ? teal : blue,
        backgroundColor: i ? teal : blue, borderDash: i ? [5, 3] : [],
      })) : [
        { label: "投入（小时）", data: points.map(p => p.minutes / 60), borderColor: blue, backgroundColor: blue },
        { label: "占当日总工时", data: points.map(p => p.percent), yAxisID: "percent",
          borderColor: teal, backgroundColor: teal, borderDash: [5, 3] },
      ],
    },
    options: {
      animation: false, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      elements: { line: { borderWidth: 2 }, point: { radius: points.length > 60 ? 1 : 3 } },
      plugins: {
        legend: { onClick: null, labels: { boxHeight: 2, boxWidth: 18 } },
        tooltip: { callbacks: { label: ({ datasetIndex, dataIndex }) => {
          const day = points[dataIndex];
          if (labels) return labels[datasetIndex] + "：" + day.values[datasetIndex];
          return datasetIndex ? "占当日总工时：" + day.percent.toFixed(1) + "%" :
            "投入：" + DailyReview.duration(day.minutes) + (day.total ? "" : "（当日无记录）");
        } } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 10, maxRotation: 0,
          callback: i => type === "bar" || points.length > 366 ? points[i].date : points[i].date.slice(5) } },
        y: { min: 0, ticks: labels ? { maxTicksLimit: 5 } : { ...ticks, color: blue } },
        percent: { display: !labels, position: "right", min: 0, max: percentMax, grid: { display: false },
          ticks: { ...ticks, color: teal, callback: n => n + "%" } },
      },
    },
  });
  reviewChart.canvas.setAttribute("aria-label", name + (labels ? labels.join("、") : "每日投入和占当日总工时比例"));
  return reviewChart;
}

function render(results,reviewReport,reviewDetailId,time,details,escapeHtml) {
  const metrics = reviewReport.metrics.map(([label, value, tip]) =>
    `<div${tip ? ` title="${escapeHtml(tip)}"` : ""}><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("");
  function row({ cells, depth = 0, title = "", hints = [], subtotal, task, detailKey, records, keepTrend, filter, excluded, expandable }, percentages) {
    const highlight = subtotal || (title && !depth);
    const active = Boolean(detailKey) && detailKey === reviewDetailId;
    const branch = expandable || (time && !task);
    const tip = active ? "再次双击收起" : branch ? "双击展开此分支并查看每日趋势" :
      keepTrend ? "双击查看当天时间片" : records?.length === 0 ? "双击查看每日趋势" : "双击查看每日趋势和时间片";
    const drill = detailKey ? `data-review-key="${escapeHtml(detailKey)}" tabindex="0" aria-current="${active}"${branch ? ` aria-expanded="${active}"` : ""} title="${tip}"` : "";
    const checkbox = filter ? `<input type="checkbox" data-review-filter="${filter.type}" value="${escapeHtml(JSON.stringify(filter.id))}"
      aria-label="${escapeHtml(cells[0])}" title="只统计和导出勾选的内容，工时和占比会随选择重新计算"
      ${excluded ? "" : "checked"} ${filter.disabled ? "disabled" : ""} />` : "";
    return `<tr ${drill} class="${highlight ? "review-total" : ""}${excluded ? " review-excluded" : ""}">${cells.map((cell, i) => {
      const hint = i ? hints[i] : title && title + " · " + tip;
      const indent = i ? "" : ` style="padding-left:${10 + depth * 16}px"`;
      const bar = percentages.includes(i) && cell !== "—" ?
        `<span class="review-bar"><i style="width:${cell}"></i></span>` : "";
      return `<td${indent}${hint ? ` title="${escapeHtml(hint)}"` : ""}>${i === 0 ? checkbox : ""}${bar}${escapeHtml(cell)}</td>`;
    }).join("")}</tr>`;
  }
  function table({ headers, rows, percentages = [], tips = [], previewLimit }) {
    return `<table><thead><tr>${headers.map((h,i) => `<th${tips[i] ? ` title="${escapeHtml(tips[i])}"` : ""}>${escapeHtml(h)}</th>`).join("")}</tr></thead>
      <tbody>${(previewLimit ? rows.slice(-previewLimit) : rows).map(item => row(item, percentages)).join("")}</tbody></table>`;
  }
  results.innerHTML = `<dl class="review-metrics" title="${escapeHtml(reviewReport.rule || "按有记录的日期计算日均；方向数不含未整理，项目数含上级项目，工作项数含系统项")}">${metrics}</dl>` +
    (reviewReport.trend ? `<section id="review-trend">
      <div id="review-details" title="${escapeHtml(reviewReport.trend.rule || "")}">${"每日趋势 · " + escapeHtml(reviewReport.trend.name)}
        <button ${reviewDetailId ? "" : "hidden"} type="button" class="icon-button" id="review-clear" title="收起" aria-label="收起"><i data-lucide="x"></i></button></div>
      <div class="review-chart"><canvas id="review-chart" role="img"></canvas></div>
    </section>` : "") +
    reviewReport.sections.filter(s => !s.details).map(s =>
      `<section>${time ? "" : `<h3>${escapeHtml(s.name)}</h3>`}${s.previewLimit && s.rows.length > s.previewLimit ? `<p>仅显示最近 ${s.previewLimit} 条，导出可查看全部。</p>` : ""}<div class="review-table">${table(s)}</div></section>`).join("");
  if (details) {
    const active = results.querySelector('[aria-current="true"]');
    active.insertAdjacentHTML("afterend", `<tr class="review-inline"><td colspan="${active.cells.length}">
      <div id="review-records">${table(details)}</div></td></tr>`);
  }
}
return {chart,render};
})();
