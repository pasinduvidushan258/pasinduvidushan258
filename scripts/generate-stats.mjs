import fs from "fs";
import path from "path";

const username = process.env.GH_USERNAME;
const token = process.env.GH_TOKEN;

if (!username || !token) {
  throw new Error("GH_USERNAME and GH_TOKEN are required.");
}

const headers = {
  Authorization: `Bearer ${token}`,
  "User-Agent": "github-analytics-generator",
};

async function graphql(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) {
    throw new Error(JSON.stringify(json.errors));
  }
  return json.data;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function getAllReposAndLanguages() {
  let cursor = null;
  let totalStars = 0;
  const langBytes = new Map();
  const langColors = new Map();
  let repoCount = 0;

  while (true) {
    const data = await graphql(
      `
        query($login: String!, $after: String) {
          user(login: $login) {
            repositories(
              first: 100
              after: $after
              ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]
              isFork: false
            ) {
              pageInfo { hasNextPage endCursor }
              nodes {
                name
                stargazerCount
                languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
                  edges {
                    size
                    node { name color }
                  }
                }
              }
            }
          }
        }
      `,
      { login: username, after: cursor }
    );

    const repos = data.user.repositories;
    for (const repo of repos.nodes) {
      repoCount++;
      totalStars += repo.stargazerCount;
      for (const edge of repo.languages.edges || []) {
        const name = edge.node.name;
        langBytes.set(name, (langBytes.get(name) || 0) + edge.size);
        if (edge.node.color) langColors.set(name, edge.node.color);
      }
    }

    if (!repos.pageInfo.hasNextPage) break;
    cursor = repos.pageInfo.endCursor;
  }

  return { totalStars, repoCount, langBytes, langColors };
}

async function getContributionsAndActivity() {
  const data = await graphql(
    `
      query($login: String!) {
        user(login: $login) {
          contributionsCollection {
            totalCommitContributions
            totalPullRequestContributions
            totalIssueContributions
            totalRepositoryContributions
            contributionCalendar {
              totalContributions
              weeks {
                contributionDays {
                  date
                  contributionCount
                }
              }
            }
          }
        }
      }
    `,
    { login: username }
  );

  const cc = data.user.contributionsCollection;
  const cal = cc.contributionCalendar;
  const days = cal.weeks.flatMap((w) => w.contributionDays);

  // Streak calculation
  let longestStreak = 0;
  let runningStreak = 0;
  for (const d of days) {
    if (d.contributionCount > 0) {
      runningStreak++;
      if (runningStreak > longestStreak) longestStreak = runningStreak;
    } else {
      runningStreak = 0;
    }
  }

  let currentStreak = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].contributionCount > 0) currentStreak++;
    else if (i === days.length - 1 && days[i].contributionCount === 0) continue;
    else break;
  }

  return {
    commits: cc.totalCommitContributions,
    prs: cc.totalPullRequestContributions,
    issues: cc.totalIssueContributions,
    contributedTo: cc.totalRepositoryContributions,
    totalContributions: cal.totalContributions,
    currentStreak,
    longestStreak,
    days,
  };
}

function buildStatsSvg({ totalStars, commits, prs, issues, contributedTo }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="240" viewBox="0 0 540 240">
  <rect width="540" height="240" rx="12" fill="#14141f" stroke="#262638"/>
  <text x="28" y="44" fill="#58a6ff" font-family="Segoe UI, Arial, sans-serif" font-size="24" font-weight="600">Stats</text>
  <g font-family="Segoe UI, Arial, sans-serif" font-size="16">
    <text x="28" y="84" fill="#c084fc">☆ Total Stars:</text><text x="210" y="84" fill="#38bdf8">${totalStars}</text>
    <text x="28" y="116" fill="#c084fc">○ Total Commits:</text><text x="210" y="116" fill="#34d399">${commits}</text>
    <text x="28" y="148" fill="#c084fc">⑂ Total PRs:</text><text x="210" y="148" fill="#38bdf8">${prs}</text>
    <text x="28" y="180" fill="#c084fc">! Total Issues:</text><text x="210" y="180" fill="#38bdf8">${issues}</text>
    <text x="28" y="212" fill="#c084fc">▣ Contributed to:</text><text x="210" y="212" fill="#38bdf8">${contributedTo}</text>
  </g>
  <circle cx="425" cy="128" r="64" fill="#c084fc" opacity="0.9"/>
  <text x="425" y="138" text-anchor="middle" fill="#14141f" font-family="Segoe UI, Arial, sans-serif" font-size="28" font-weight="700">GH</text>
</svg>`;
}

function buildLanguagesSvg(langBytes, langColors) {
  const entries = [...langBytes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const total = entries.reduce((sum, [, v]) => sum + v, 0) || 1;

  const r = 56;
  const circumference = 2 * Math.PI * r;
  let offset = 0;

  const arcs = entries
    .map(([lang, bytes]) => {
      const pct = bytes / total;
      const len = pct * circumference;
      const color = langColors.get(lang) || "#58a6ff";
      const seg = `<circle cx="415" cy="132" r="${r}" fill="none" stroke="${color}" stroke-width="26" stroke-dasharray="${len} ${circumference}" stroke-dashoffset="${-offset}" transform="rotate(-90 415 132)"/>`;
      offset += len;
      return seg;
    })
    .join("\n  ");

  const legend = entries
    .map(([lang, bytes], idx) => {
      const y = 84 + idx * 32;
      const pct = ((bytes / total) * 100).toFixed(1);
      const color = langColors.get(lang) || "#58a6ff";
      return `<rect x="28" y="${y - 14}" width="16" height="16" fill="${color}"/>
      <text x="54" y="${y}" fill="#38bdf8" font-family="Segoe UI, Arial, sans-serif" font-size="16">${escapeXml(lang)} (${pct}%)</text>`;
    })
    .join("\n  ");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="240" viewBox="0 0 540 240">
  <rect width="540" height="240" rx="12" fill="#14141f" stroke="#262638"/>
  <text x="28" y="44" fill="#58a6ff" font-family="Segoe UI, Arial, sans-serif" font-size="24" font-weight="600">Top Languages (All Repos)</text>
  ${legend}
  <circle cx="415" cy="132" r="${r}" fill="none" stroke="#262638" stroke-width="26"/>
  ${arcs}
</svg>`;
}

function buildStreakSvg({ totalContributions, currentStreak, longestStreak }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="190" viewBox="0 0 760 190">
  <rect width="760" height="190" rx="12" fill="#14141f" stroke="#262638"/>
  <text x="145" y="88" text-anchor="middle" fill="#60a5fa" font-family="Segoe UI, Arial, sans-serif" font-size="38" font-weight="700">${totalContributions}</text>
  <text x="145" y="124" text-anchor="middle" fill="#60a5fa" font-family="Segoe UI, Arial, sans-serif" font-size="18">Total Contributions</text>
  <line x1="280" y1="30" x2="280" y2="160" stroke="#334155"/>

  <circle cx="380" cy="95" r="52" fill="none" stroke="#3b82f6" stroke-width="6"/>
  <text x="380" y="106" text-anchor="middle" fill="#c084fc" font-family="Segoe UI, Arial, sans-serif" font-size="34" font-weight="700">${currentStreak}</text>
  <text x="380" y="172" text-anchor="middle" fill="#e2e8f0" font-family="Segoe UI, Arial, sans-serif" font-size="17" font-weight="600">Current Streak</text>
  <line x1="480" y1="30" x2="480" y2="160" stroke="#334155"/>

  <text x="620" y="88" text-anchor="middle" fill="#60a5fa" font-family="Segoe UI, Arial, sans-serif" font-size="38" font-weight="700">${longestStreak}</text>
  <text x="620" y="124" text-anchor="middle" fill="#60a5fa" font-family="Segoe UI, Arial, sans-serif" font-size="18">Longest Streak</text>
</svg>`;
}

function buildContributionGraphSvg(days) {
  const recent = days.slice(-90);
  const max = Math.max(...recent.map((d) => d.contributionCount), 1);
  const width = 1080;
  const height = 220;
  const padX = 40;
  const padY = 30;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const points = recent.map((d, i) => {
    const x = padX + (i / Math.max(recent.length - 1, 1)) * plotW;
    const y = padY + plotH - (d.contributionCount / max) * plotH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" rx="12" fill="#0d1117" stroke="#21262d"/>
  <text x="40" y="24" fill="#8b949e" font-family="Segoe UI, Arial, sans-serif" font-size="14">Contribution Graph (Last 90 Days)</text>
  <polyline fill="none" stroke="#58a6ff" stroke-width="2.5" points="${points.join(" ")}"/>
</svg>`;
}

async function main() {
  const outDir = path.resolve("assets");
  fs.mkdirSync(outDir, { recursive: true });

  const repoData = await getAllReposAndLanguages();
  const contribData = await getContributionsAndActivity();

  fs.writeFileSync(
    path.join(outDir, "stats.svg"),
    buildStatsSvg({
      totalStars: repoData.totalStars,
      commits: contribData.commits,
      prs: contribData.prs,
      issues: contribData.issues,
      contributedTo: contribData.contributedTo,
    })
  );

  fs.writeFileSync(
    path.join(outDir, "languages.svg"),
    buildLanguagesSvg(repoData.langBytes, repoData.langColors)
  );

  fs.writeFileSync(
    path.join(outDir, "streak.svg"),
    buildStreakSvg(contribData)
  );

  fs.writeFileSync(
    path.join(outDir, "contribution-graph.svg"),
    buildContributionGraphSvg(contribData.days)
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});