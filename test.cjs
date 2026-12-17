// 실제 supabase.sql을 로컬 Postgres(PGlite)에 올리고 브라우저로 끝까지 눌러 본다.
// 실행: npm i --no-save @electric-sql/pglite playwright && node test.cjs
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const { randomUUID } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");
const { chromium } = require("playwright");

(async () => {
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated;");
  const sql = fs.readFileSync(path.join(__dirname, "supabase.sql"), "utf8").replace("values (1, encode(sha256(convert_to('__ADMIN_PW__'", "values (1, encode(sha256(convert_to('pw1'");
  await db.exec(sql);
  await db.exec(sql); // 재실행 안전
  await db.exec("set role anon");
  const call = async (fn, args) => {
    const k = Object.keys(args);
    const r = await db.query(`select public.${fn}(${k.map((n, i) => `${n} => $${i + 1}`).join(", ")}) as v`, Object.values(args));
    return r.rows[0].v;
  };
  const submit = (p_name, p_amount, p_token = randomUUID()) => call("guess_submit", { p_token, p_name, p_amount });

  // 권한
  await assert.rejects(db.query("select * from public.guess_entries"), /permission denied/);
  await assert.rejects(db.query("select * from public.guess_state"), /permission denied/);
  await assert.rejects(db.query("select * from public.guess_ranked()"), /permission denied/);
  await assert.rejects(call("guess_admin", { p_pw: "x" }), /bad_password/);
  await assert.rejects(call("guess_answer", { p_pw: null, p_answer: 1 }), /bad_password/);
  // 입력 검증
  await assert.rejects(submit("  ", 1), /bad_name/);
  await assert.rejects(submit("가", -1), /bad_amount/);
  await assert.rejects(submit("가", null), /bad_amount/);
  // 제출·수정·이름 중복·발표 전 비공개
  const t = randomUUID();
  await submit("가", 900, t);
  let v = await submit("가", 1000, t);
  assert.deepEqual([v.count, v.me.amount, v.me.rank, v.winners, v.answer], [1, 1000, null, null, null]);
  assert.deepEqual(v.entries, [{ no: 1, name: "가", amount: 1000, rank: null }]); // token은 안 나간다
  await assert.rejects(submit(" 가 ", 5), /dup_name/);
  // 이름으로 들어가기: 같은 기록·같은 번호
  assert.equal(await call("guess_login", { p_name: " 가 " }), t);
  assert.equal(await call("guess_login", { p_name: "없는이름" }), null);
  assert.equal(await call("guess_login", { p_name: null }), null);
  // 예약: 발표 시각 전에는 정답·순위가 새지 않고 접수도 계속된다
  const hour = 3600e3, time = (ms) => new Date(Date.now() + ms).toISOString();
  await assert.rejects(call("guess_schedule", { p_pw: "x", p_answer: 1, p_at: time(0) }), /bad_password/);
  await assert.rejects(call("guess_schedule", { p_pw: "pw1", p_answer: null, p_at: time(0) }), /bad_amount/);
  await assert.rejects(call("guess_schedule", { p_pw: "pw1", p_answer: 1, p_at: null }), /bad_time/);
  await assert.rejects(db.query("select public.guess_revealed()"), /permission denied/);
  v = await call("guess_schedule", { p_pw: "pw1", p_answer: 777, p_at: time(hour) });
  assert.deepEqual([v.answer, v.revealed, v.entries[0].rank], [777, false, null]);
  v = await call("guess_view", { p_token: t });
  assert.ok(!JSON.stringify(v).includes("777")); assert.deepEqual([v.answer, v.winners, v.me.diff, v.me.rank], [null, null, null, null]);
  // 시간이 흘러 발표 시각을 지나면 아무것도 누르지 않아도 발표된다
  await call("guess_schedule", { p_pw: "pw1", p_answer: 777, p_at: time(1500) });
  assert.equal((await call("guess_view", {})).answer, null);
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal((await call("guess_view", {})).answer, 777);
  await assert.rejects(submit("늦음", 1), /closed/);
  await call("guess_answer", { p_pw: "pw1", p_answer: null });
  // 위아래 같은 차이 = 공동 당첨, 마감 뒤 제출 차단
  await submit("나", 1200); await submit("다", 5000);
  v = await call("guess_answer", { p_pw: "pw1", p_answer: 1100 });
  assert.deepEqual(v.entries.map((e) => [e.name, e.diff, e.rank]), [["가", 100, 1], ["나", 100, 1], ["다", 3900, 3]]);
  await assert.rejects(submit("라", 1100), /closed/);
  v = await call("guess_delete", { p_pw: "pw1", p_name: null });
  assert.deepEqual([v.entries, v.answer], [[], null]);

  await call("guess_schedule", { p_pw: "pw1", p_answer: 1, p_at: time(hour) }); await call("guess_answer", { p_pw: "pw1", p_answer: null });

  // 브라우저
  const browser = await chromium.launch();
  const errors = [];
  const open = async (hash = "") => {
    const page = await (await browser.newContext({ viewport: { width: 375, height: 740 } })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => d.accept());
    await page.route("**/rest/v1/rpc/*", async (r) => {
      try {
        r.fulfill({ json: await call(r.request().url().split("/").pop(), r.request().postDataJSON()) });
      } catch (e) { r.fulfill({ status: 400, json: { message: e.message } }); }
    });
    await page.route("http://site.test/", (r) => r.fulfill({ path: path.join(__dirname, "index.html") }));
    await page.addInitScript(() => { crypto.randomUUID ??= () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)); });
    await page.goto("http://site.test/" + hash);
    return page;
  };
  const shot = (p, n) => process.env.SHOTS && p.screenshot({ path: path.join(process.env.SHOTS, n + ".png"), fullPage: true });
  const a = await open(); await a.waitForSelector("#nameForm:visible"); assert.ok(await a.isHidden("#board")); await shot(a, "1-name");
  await a.fill("#name", "김하나"); await a.press("#name", "Enter");
  await a.locator("#amount").pressSequentially("12345678");
  assert.equal(await a.inputValue("#amount"), "12,345,678");
  assert.equal(await a.textContent("#read"), "1234만 5678원"); await shot(a, "2-amount");
  await a.press("#amount", "Enter"); await a.waitForSelector("#done:visible"); await shot(a, "3-done");
  await a.reload(); await a.waitForSelector("#done:visible"); // 새로고침해도 기억
  const b = await open(); await b.fill("#name", "김 하나"); await b.press("#name", "Enter"); // 다른 기기, 같은 이름 → 같은 기록
  await b.waitForSelector("#done:visible");
  assert.deepEqual([await b.textContent("#doneNo"), await b.textContent("#doneName"), await b.textContent("#doneAmount")], ["1번", "김하나", "12,345,678원"]);
  await b.click("#edit"); await b.fill("#amount", "12000001"); await b.press("#amount", "Enter"); await b.waitForSelector("#done:visible");
  await a.reload(); await a.waitForSelector("#done:visible"); assert.equal(await a.textContent("#doneAmount"), "12,000,001원"); // 고친 것도 공유
  await a.click("#edit"); await a.fill("#amount", "12345678"); await a.press("#amount", "Enter"); await a.waitForSelector("#done:visible");
  await b.click("#other"); // 다른 이름으로 들어가도 김하나의 기록은 그대로여야 한다
 
  await b.fill("#name", "<b>이둘</b>"); await b.press("#name", "Enter");
  await b.fill("#amount", "10000000"); await b.press("#amount", "Enter"); await b.waitForSelector("#done:visible");
  for (const [n, m] of [["박서준", 9900000], ["이하늘", 15000000], ["최유나", 8880000], ["정민", 1000000000000], ["가나다라마바사아자차카타파하가나다라마바", 11000000], ["오세아", 12100]]) await submit(n, m);
  const bd = await open("#board"); await bd.waitForSelector(".note");
  assert.equal(await bd.locator(".note").count(), 8);
  assert.equal(await bd.locator(".note b").nth(1).textContent(), "<b>이둘</b>"); // 이름은 글자로만
  await a.reload(); await a.waitForSelector(".note"); await shot(a, "3-done");
  const big = await open("#board"); await big.setViewportSize({ width: 1280, height: 720 }); await big.waitForSelector(".note"); await shot(big, "6-board");
  const ad = await open("#admin"); await ad.fill("#pw", "틀림"); await ad.press("#pw", "Enter");
  await ad.waitForFunction(() => document.getElementById("msg").textContent.includes("비밀번호"));
  await ad.fill("#pw", "pw1"); await ad.press("#pw", "Enter"); await ad.waitForSelector("#panel:visible");
  assert.equal(await ad.locator("#rows tr").count(), 8);
  const local = (ms) => new Date(Date.now() + 9 * hour + ms).toISOString().slice(0, 16);
  await ad.fill("#answer", "12000000"); await ad.fill("#at", local(48 * hour)); await ad.click("#answerForm .main");
  await ad.waitForFunction(() => document.getElementById("adminWin").textContent.includes("예약됨")); await shot(ad, "7-scheduled");
  await a.reload(); await a.waitForSelector("#done:visible"); // 예약만으로는 공개되지 않는다
  assert.match(await a.textContent("#when"), /월 .*에$/); await shot(a, "3-done");
  await ad.fill("#at", local(-hour)); await ad.click("#answerForm .main");
  await ad.waitForSelector("#adminWin .winner"); await shot(ad, "4-admin");
  for (const p of [a, ad, bd, big]) assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "가로 넘침");
  assert.equal(await ad.textContent("#adminWin .winner"), "김하나");
  await a.waitForSelector("#result:visible", { timeout: 15000 }); // 새로고침 없이 결과로 바뀜
  assert.equal(await a.textContent("#winners .winner"), "김하나"); assert.equal(await a.textContent(".note.win b"), "김하나"); await shot(a, "5-result");
  await ad.click("#reset"); await ad.waitForFunction(() => document.getElementById("total").textContent === "0");
  assert.deepEqual(errors, []);
  await browser.close();
  console.log("모두 통과");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
