(function () {
    const SUPABASE_URL = "https://oytlacawmcctwetutjif.supabase.co";
    const SUPABASE_KEY = "sb_publishable_z4ymRwxP9F4IsKvMuCOOKQ_LfnW9ii5";

    function getClient() {
        if (typeof supabaseClient !== "undefined") return supabaseClient;
        if (window.supabase && typeof window.supabase.createClient === "function") {
            return window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
        }
        throw new Error("Supabase client not available");
    }

    async function getCompanySession() {
        if (typeof window.getCurrentSessionProfile === "function") {
            const session = await window.getCurrentSessionProfile();
            const companyId = typeof window.requireCompanyId === "function"
                ? window.requireCompanyId(session.profile)
                : session.profile?.company_id;
            return { user: session.user, profile: session.profile, companyId };
        }

        const client = getClient();
        const { data: { user } } = await client.auth.getUser();
        if (!user) return { user: null, profile: null, companyId: null };

        const { data: profile, error } = await client.from("profiles").select("*").eq("id", user.id).single();
        if (error) throw error;
        if (!profile?.company_id) throw new Error("Your profile is not linked to a company yet.");
        return { user, profile, companyId: profile.company_id };
    }

    function withTenant(query, companyId) {
        return query.eq("company_id", companyId);
    }

    function toDateKey(d) { return d.toISOString().split("T")[0]; }
    function daysInMonth(y, m) { return new Date(y, m + 1, 0).getDate(); }
    function isWeekend(d) { const x = d.getDay(); return x === 0 || x === 6; }
    function monthLabel(d) { return d.toLocaleDateString(undefined, { month: "long", year: "numeric" }); }
    function monthShort(i) { return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][i]; }
    function normLeave(s) { return String(s || "").trim().toLowerCase(); }

    function normAttendance(status, hasCheckIn) {
        const s = String(status || "").trim().toLowerCase();
        if (s === "present") return "present";
        if (s === "absent") return "absent";
        if (s === "late" || s === "half-day" || s === "half day" || s === "halfday") return "warning";
        return hasCheckIn ? "present" : "none";
    }

    function parseMonthValue(v) {
        const [y, m] = String(v || "").split("-");
        const year = Number(y), monthIdx = Number(m) - 1;
        if (!year || monthIdx < 0) throw new Error("Invalid month value");
        return { year, monthIdx };
    }

    function ensureMonthValue(input) {
        if (!input.value) {
            const d = new Date();
            input.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        }
    }

    function ensureDateValue(input) { if (!input.value) input.value = toDateKey(new Date()); }

    function buildAttendanceMap(rows) {
        const map = new Map();
        const rank = { warning: 3, present: 2, absent: 1, none: 0 };
        (rows || []).forEach((r) => {
            const key = r.date;
            const val = normAttendance(r.status, !!r.check_in);
            const cur = map.get(key);
            if (!cur || rank[val] > rank[cur]) map.set(key, val);
        });
        return map;
    }

    function enumerateLeaveDates(leaveRows, start, end) {
        const full = new Set(), half = new Set();
        (leaveRows || []).forEach((l) => {
            if (normLeave(l.status) !== "approved") return;
            const slot = String(l.time_slot || "").toLowerCase();
            const isHalf = slot === "morning" || slot === "afternoon";
            if (l.single_date) {
                const d = new Date(`${l.single_date}T00:00:00`);
                if (d >= start && d <= end && !isWeekend(d)) (isHalf ? half : full).add(toDateKey(d));
                return;
            }
            if (!l.from_date || !l.to_date) return;
            let c = new Date(`${l.from_date}T00:00:00`);
            const e = new Date(`${l.to_date}T00:00:00`);
            while (c <= e) {
                if (c >= start && c <= end && !isWeekend(c)) (isHalf ? half : full).add(toDateKey(c));
                c.setDate(c.getDate() + 1);
            }
        });
        return { full, half };
    }

    async function fetchMonthlyAttendanceAndLeaves(client, companyId, userId, start, end) {
        const s = toDateKey(start), e = toDateKey(end);
        const aP = withTenant(client.from("attendance").select("date,status,check_in").eq("user_id", userId).gte("date", s).lte("date", e), companyId);
        const lP = withTenant(client.from("leave_requests").select("single_date,from_date,to_date,status,time_slot").eq("user_id", userId).or(`single_date.gte.${s},from_date.lte.${e}`), companyId);
        const [{ data: a, error: ae }, { data: l, error: le }] = await Promise.all([aP, lP]);
        if (ae) throw ae;
        if (le) throw le;
        return { attendanceRows: a || [], leaveRows: l || [] };
    }

    function calculateMonthlySummary(year, monthIdx, attendanceRows, leaveRows) {
        const totalDays = daysInMonth(year, monthIdx);
        const start = new Date(year, monthIdx, 1), end = new Date(year, monthIdx, totalDays), now = new Date();
        const attendance = buildAttendanceMap(attendanceRows);
        const { full, half } = enumerateLeaveDates(leaveRows, start, end);
        const dayStatus = new Map();
        let workingDays = 0, absentDays = 0, warningDays = 0, presentEquivalent = 0;

        for (let day = 1; day <= totalDays; day++) {
            const d = new Date(year, monthIdx, day), key = toDateKey(d), st = attendance.get(key);
            if (full.has(key)) { dayStatus.set(key, "leave"); continue; }
            if (half.has(key)) {
                dayStatus.set(key, "warning");
                if (!isWeekend(d) && d <= now) { workingDays += 1; warningDays += 1; presentEquivalent += 0.5; }
                continue;
            }
            if (isWeekend(d) || d > now) continue;
            workingDays += 1;
            if (st === "present") { dayStatus.set(key, "present"); presentEquivalent += 1; }
            else if (st === "warning") { dayStatus.set(key, "warning"); warningDays += 1; presentEquivalent += 0.5; }
            else { dayStatus.set(key, "absent"); absentDays += 1; }
        }

        return { year, monthIdx, totalDays, todayKey: toDateKey(now), dayStatus, summary: { workingDays: Math.max(workingDays, 0), presentEquivalent, absentDays, warningDays } };
    }

    function renderCalendar(target, model) {
        if (!target) return;
        target.innerHTML = "";
        const first = new Date(model.year, model.monthIdx, 1).getDay();
        for (let i = 0; i < first; i++) {
            const el = document.createElement("div"); el.className = "day-cell empty"; target.appendChild(el);
        }
        for (let d = 1; d <= model.totalDays; d++) {
            const date = new Date(model.year, model.monthIdx, d), key = toDateKey(date);
            const el = document.createElement("div"); el.className = "day-cell";
            if (isWeekend(date)) el.classList.add("weekend");
            if (key === model.todayKey) el.classList.add("today");
            const st = model.dayStatus.get(key);
            let tag = "";
            if (st === "present") { el.classList.add("present"); tag = "P"; }
            else if (st === "absent") { el.classList.add("absent"); tag = "A"; }
            else if (st === "warning") { el.classList.add("warning"); tag = "L/H"; }
            else if (st === "leave") { el.classList.add("leave"); tag = "LV"; }
            el.innerHTML = `<span>${d}</span><span class="day-status">${tag}</span>`;
            target.appendChild(el);
        }
    }

    function calculateTrendForYear(year, attendanceRows, leaveRows) {
        const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const attendance = buildAttendanceMap(attendanceRows), trend = [];
        for (let m = 0; m < 12; m++) {
            const start = new Date(year, m, 1), end = new Date(year, m, daysInMonth(year, m));
            const { full, half } = enumerateLeaveDates(leaveRows, start, end);
            let workingDays = 0, presentEq = 0;
            for (let d = 1; d <= daysInMonth(year, m); d++) {
                const x = new Date(year, m, d), key = toDateKey(x);
                if (isWeekend(x) || x > today || full.has(key)) continue;
                workingDays += 1;
                const st = attendance.get(key);
                if (st === "present") presentEq += 1;
                else if (st === "warning" || half.has(key)) presentEq += 0.5;
            }
            const percent = workingDays > 0 ? Math.round((presentEq / workingDays) * 100) : 0;
            trend.push({ month: monthShort(m), percent: Math.max(0, Math.min(percent, 100)) });
        }
        return trend;
    }

    function renderTrend(target, trendRows, fillClass) {
        if (!target) return;
        target.innerHTML = "";
        trendRows.forEach((row) => {
            const col = document.createElement("div");
            col.className = "bar-col";
            const h = row.percent === 0 ? 2 : row.percent;
            col.innerHTML = `<div class="bar-value">${row.percent}%</div><div class="bar-wrap"><div class="${fillClass}" style="height:${h}%;"></div></div><div class="bar-label">${row.month}</div>`;
            target.appendChild(col);
        });
    }

    async function initEmployeeReports(client) {
        if (!window.location.pathname.includes("/employee/reports.html")) return;

        const monthInput = document.getElementById("reportMonth");
        const reportState = document.getElementById("reportState");
        const calendarGrid = document.getElementById("calendarGrid");
        const trendChart = document.getElementById("trendChart");
        if (!monthInput || !reportState || !calendarGrid || !trendChart) return;

        const { user, companyId } = await getCompanySession();
        if (!user) { window.location.href = "../index.html"; return; }

        ensureMonthValue(monthInput);
        const setState = (msg, err) => { reportState.textContent = msg; reportState.className = err ? "state-msg error" : "state-msg"; };

        async function loadMonthly() {
            const { year, monthIdx } = parseMonthValue(monthInput.value);
            const start = new Date(year, monthIdx, 1), end = new Date(year, monthIdx, daysInMonth(year, monthIdx));
            const { attendanceRows, leaveRows } = await fetchMonthlyAttendanceAndLeaves(client, companyId, user.id, start, end);
            const model = calculateMonthlySummary(year, monthIdx, attendanceRows, leaveRows);
            const titleEl = document.getElementById("reportTitle");
            if (titleEl) titleEl.textContent = `My Attendance Report - ${monthLabel(start)}`;
            renderCalendar(calendarGrid, model);
            document.getElementById("workingDaysCount").textContent = model.summary.workingDays;
            document.getElementById("presentDaysCount").textContent = model.summary.presentEquivalent.toFixed(1);
            document.getElementById("absentDaysCount").textContent = model.summary.absentDays;
            document.getElementById("lateHalfCount").textContent = model.summary.warningDays;
        }

        async function loadLeaveSummary() {
            const { data, error } = await withTenant(client.from("leave_requests").select("status").eq("user_id", user.id), companyId);
            if (error) throw error;
            let pending = 0, approved = 0, rejected = 0;
            (data || []).forEach((r) => {
                const s = normLeave(r.status);
                if (s === "pending") pending += 1;
                else if (s === "approved") approved += 1;
                else if (s === "rejected") rejected += 1;
            });
            document.getElementById("pendingLeaves").textContent = pending;
            document.getElementById("approvedLeaves").textContent = approved;
            document.getElementById("rejectedLeaves").textContent = rejected;
        }

        async function loadTrend() {
            const { year } = parseMonthValue(monthInput.value);
            const start = `${year}-01-01`, end = `${year}-12-31`;
            const a = withTenant(client.from("attendance").select("date,status,check_in").eq("user_id", user.id).gte("date", start).lte("date", end), companyId);
            const l = withTenant(client.from("leave_requests").select("single_date,from_date,to_date,status,time_slot").eq("user_id", user.id).or(`single_date.gte.${start},from_date.lte.${end}`), companyId);
            const [{ data: attendanceRows, error: ae }, { data: leaveRows, error: le }] = await Promise.all([a, l]);
            if (ae) throw ae;
            if (le) throw le;
            renderTrend(trendChart, calculateTrendForYear(year, attendanceRows || [], leaveRows || []), "bar-fill");
        }

        async function refresh() {
            try { setState("Loading report...", false); await Promise.all([loadMonthly(), loadLeaveSummary(), loadTrend()]); setState("Report updated.", false); }
            catch (e) { console.error(e); setState(`Failed to load report: ${e.message || "Unknown error"}`, true); }
        }

        monthInput.addEventListener("change", refresh);
        await refresh();
    }

    async function initManagerReports(client) {
        if (!window.location.pathname.includes("/manager/reports.html")) return;

        const reportState = document.getElementById("managerReportState");
        const selfState = document.getElementById("managerSelfState");
        const snapshotDateInput = document.getElementById("managerSnapshotDate");
        const teamMonthInput = document.getElementById("managerTeamMonth");
        const selfMonthInput = document.getElementById("managerSelfMonth");
        if (!reportState || !selfState || !snapshotDateInput || !teamMonthInput || !selfMonthInput) return;

        const { user, profile, companyId } = await getCompanySession();
        if (!user) { window.location.href = "../index.html"; return; }

        ensureDateValue(snapshotDateInput);
        ensureMonthValue(teamMonthInput);
        ensureMonthValue(selfMonthInput);

        const setState = (el, msg, err) => { el.textContent = msg; el.className = err ? "report-state error" : "report-state"; };

        async function loadTeamProfiles() {
            const byMgr = await withTenant(client.from("profiles").select("id,full_name,email,department").eq("manager_id", user.id).eq("role", "employee").order("full_name", { ascending: true }), companyId);
            if (byMgr.error) throw byMgr.error;
            if ((byMgr.data || []).length) return byMgr.data;
            const managerDepartment = profile?.department;
            if (!managerDepartment) return [];
            const fb = await withTenant(client.from("profiles").select("id,full_name,email,department").eq("department", managerDepartment).eq("role", "employee").order("full_name", { ascending: true }), companyId);
            if (fb.error) throw fb.error;
            return fb.data || [];
        }

        async function loadTeamSnapshot(team) {
            document.getElementById("teamTotalEmployees").textContent = team.length;
            if (!team.length) { document.getElementById("teamPresentCount").textContent = 0; document.getElementById("teamAbsentCount").textContent = 0; return; }
            const ids = team.map((e) => e.id), snap = snapshotDateInput.value;
            const a = await withTenant(client.from("attendance").select("user_id,status,check_in").in("user_id", ids).eq("date", snap), companyId);
            if (a.error) throw a.error;
            const l = await withTenant(client.from("leave_requests").select("user_id,single_date,from_date,to_date,status,time_slot").in("user_id", ids).eq("status", "approved"), companyId);
            if (l.error) throw l.error;

            const leaveFull = new Set();
            (l.data || []).forEach((x) => {
                const half = ["morning", "afternoon"].includes(String(x.time_slot || "").toLowerCase());
                if (half) return;
                if ((x.single_date && x.single_date === snap) || (x.from_date && x.to_date && snap >= x.from_date && snap <= x.to_date)) leaveFull.add(x.user_id);
            });
            const present = new Set();
            (a.data || []).forEach((r) => { const s = normAttendance(r.status, !!r.check_in); if (s === "present" || s === "warning") present.add(r.user_id); });

            let absent = 0;
            team.forEach((e) => { if (!present.has(e.id) && !leaveFull.has(e.id)) absent += 1; });
            document.getElementById("teamPresentCount").textContent = present.size;
            document.getElementById("teamAbsentCount").textContent = absent;
        }

        async function loadTeamAttendanceTable(team) {
            const tbody = document.getElementById("teamAttendanceTableBody");
            tbody.innerHTML = "";
            if (!team.length) { tbody.innerHTML = '<tr><td colspan="5">No team employees mapped.</td></tr>'; return; }

            const ids = team.map((e) => e.id);
            const { year, monthIdx } = parseMonthValue(teamMonthInput.value);
            const total = daysInMonth(year, monthIdx), start = new Date(year, monthIdx, 1), end = new Date(year, monthIdx, total), now = new Date();
            const a = await withTenant(client.from("attendance").select("user_id,date,status,check_in").in("user_id", ids).gte("date", toDateKey(start)).lte("date", toDateKey(end)), companyId);
            if (a.error) throw a.error;
            const l = await withTenant(client.from("leave_requests").select("user_id,single_date,from_date,to_date,status,time_slot").in("user_id", ids).or(`single_date.gte.${toDateKey(start)},from_date.lte.${toDateKey(end)}`), companyId);
            if (l.error) throw l.error;

            const aBy = new Map(), lBy = new Map();
            (a.data || []).forEach((r) => { if (!aBy.has(r.user_id)) aBy.set(r.user_id, []); aBy.get(r.user_id).push(r); });
            (l.data || []).forEach((r) => { if (!lBy.has(r.user_id)) lBy.set(r.user_id, []); lBy.get(r.user_id).push(r); });

            const rows = team.map((emp) => {
                const map = buildAttendanceMap(aBy.get(emp.id) || []);
                const leave = enumerateLeaveDates(lBy.get(emp.id) || [], start, end);
                let work = 0, eq = 0;
                for (let d = 1; d <= total; d++) {
                    const x = new Date(year, monthIdx, d), key = toDateKey(x);
                    if (isWeekend(x) || x > now || leave.full.has(key)) continue;
                    work += 1;
                    const s = map.get(key);
                    if (s === "present") eq += 1;
                    else if (s === "warning" || leave.half.has(key)) eq += 0.5;
                }
                const percent = work > 0 ? Math.round((eq / work) * 100) : 0;
                return { name: emp.full_name, percent, presentEquivalent: eq.toFixed(1), workingDays: work };
            }).sort((x, y) => y.percent - x.percent);

            const best = rows.length ? rows[0].percent : null, worst = rows.length ? rows[rows.length - 1].percent : null;
            tbody.innerHTML = rows.map((r) => {
                const tag = r.percent === best ? '<span class="rank-badge best">Best</span>' : (r.percent === worst ? '<span class="rank-badge worst">Needs Improvement</span>' : "");
                return `<tr><td>${r.name}</td><td class="percent-cell"><strong>${r.percent}%</strong><div class="bar-track"><div class="bar-fill" style="width:${r.percent}%;"></div></div></td><td>${r.presentEquivalent}</td><td>${r.workingDays}</td><td>${tag}</td></tr>`;
            }).join("");
        }

        async function loadTeamLeaveHistory(team) {
            const tbody = document.getElementById("teamLeaveTableBody");
            tbody.innerHTML = "";
            if (!team.length) { tbody.innerHTML = '<tr><td colspan="4">No team employees mapped.</td></tr>'; return; }

            const ids = team.map((e) => e.id), names = new Map(team.map((e) => [e.id, e.full_name]));
            const { year, monthIdx } = parseMonthValue(teamMonthInput.value);
            const start = toDateKey(new Date(year, monthIdx, 1)), end = toDateKey(new Date(year, monthIdx, daysInMonth(year, monthIdx)));
            const q = await withTenant(client.from("leave_requests").select("user_id,single_date,from_date,to_date,reason,status,applied_at").in("user_id", ids).or(`single_date.gte.${start},from_date.lte.${end}`).order("applied_at", { ascending: false }), companyId);
            if (q.error) throw q.error;
            if (!q.data || !q.data.length) { tbody.innerHTML = '<tr><td colspan="4">No leave history for selected month.</td></tr>'; return; }

            tbody.innerHTML = q.data.map((r) => {
                const dateText = r.single_date || (r.from_date && r.to_date ? `${r.from_date} to ${r.to_date}` : "-");
                const s = normLeave(r.status) || "pending";
                return `<tr><td>${names.get(r.user_id) || "Unknown"}</td><td>${dateText}</td><td>${r.reason || "-"}</td><td><span class="status-pill ${s}">${s}</span></td></tr>`;
            }).join("");
        }

        async function loadSelfReport() {
            const { year, monthIdx } = parseMonthValue(selfMonthInput.value);
            const start = new Date(year, monthIdx, 1), end = new Date(year, monthIdx, daysInMonth(year, monthIdx));
            document.getElementById("managerSelfReportTitle").textContent = `My Self Report - ${monthLabel(start)}`;

            const { attendanceRows, leaveRows } = await fetchMonthlyAttendanceAndLeaves(client, companyId, user.id, start, end);
            const model = calculateMonthlySummary(year, monthIdx, attendanceRows, leaveRows);
            renderCalendar(document.getElementById("managerSelfCalendarGrid"), model);
            document.getElementById("selfWorkingDaysCount").textContent = model.summary.workingDays;
            document.getElementById("selfPresentDaysCount").textContent = model.summary.presentEquivalent.toFixed(1);
            document.getElementById("selfAbsentDaysCount").textContent = model.summary.absentDays;
            document.getElementById("selfLateHalfCount").textContent = model.summary.warningDays;

            const leaveQ = await withTenant(client.from("leave_requests").select("status").eq("user_id", user.id), companyId);
            if (leaveQ.error) throw leaveQ.error;
            let pending = 0, approved = 0, rejected = 0;
            (leaveQ.data || []).forEach((r) => { const s = normLeave(r.status); if (s === "pending") pending += 1; else if (s === "approved") approved += 1; else if (s === "rejected") rejected += 1; });
            document.getElementById("selfPendingLeaves").textContent = pending;
            document.getElementById("selfApprovedLeaves").textContent = approved;
            document.getElementById("selfRejectedLeaves").textContent = rejected;

            const ys = `${year}-01-01`, ye = `${year}-12-31`;
            const a = withTenant(client.from("attendance").select("date,status,check_in").eq("user_id", user.id).gte("date", ys).lte("date", ye), companyId);
            const l = withTenant(client.from("leave_requests").select("single_date,from_date,to_date,status,time_slot").eq("user_id", user.id).or(`single_date.gte.${ys},from_date.lte.${ye}`), companyId);
            const [{ data: ay, error: ae }, { data: ly, error: le }] = await Promise.all([a, l]);
            if (ae) throw ae;
            if (le) throw le;
            renderTrend(document.getElementById("managerSelfTrendChart"), calculateTrendForYear(year, ay || [], ly || []), "bar-fill-self");
        }

        async function refreshTeam() {
            try {
                setState(reportState, "Loading manager report...", false);
                const team = await loadTeamProfiles();
                await Promise.all([loadTeamSnapshot(team), loadTeamAttendanceTable(team), loadTeamLeaveHistory(team)]);
                setState(reportState, "Manager report updated.", false);
            } catch (e) {
                console.error(e);
                setState(reportState, `Failed to load manager report: ${e.message || "Unknown error"}`, true);
            }
        }

        async function refreshSelf() {
            try { setState(selfState, "Loading self report...", false); await loadSelfReport(); setState(selfState, "Self report updated.", false); }
            catch (e) { console.error(e); setState(selfState, `Failed to load self report: ${e.message || "Unknown error"}`, true); }
        }

        snapshotDateInput.addEventListener("change", refreshTeam);
        teamMonthInput.addEventListener("change", refreshTeam);
        selfMonthInput.addEventListener("change", refreshSelf);
        await Promise.all([refreshTeam(), refreshSelf()]);
    }

    async function initAdminReports(client) {
        if (!window.location.pathname.includes("/admin/reports.html")) return;

        const monthInput = document.getElementById("adminReportMonth");
        const stateEl = document.getElementById("adminReportState");
        const roleAdminEl = document.getElementById("roleAdminCount");
        const roleManagerEl = document.getElementById("roleManagerCount");
        const roleEmployeeEl = document.getElementById("roleEmployeeCount");
        const deptAttendanceEl = document.getElementById("deptAttendanceChart");
        const deptLeaveEl = document.getElementById("deptLeaveChart");

        if (!monthInput || !stateEl || !roleAdminEl || !roleManagerEl || !roleEmployeeEl || !deptAttendanceEl || !deptLeaveEl) return;

        const { user, companyId } = await getCompanySession();
        if (!user) { window.location.href = "../index.html"; return; }

        ensureMonthValue(monthInput);
        const setState = (msg, err) => { stateEl.textContent = msg; stateEl.className = err ? "report-state error" : "report-state"; };

        function overlapLeaveDays(row, start, end) {
            const status = normLeave(row.status);
            if (status !== "approved") return 0;

            const slot = String(row.time_slot || "").toLowerCase();
            const isHalf = slot === "morning" || slot === "afternoon";

            if (row.single_date) {
                const d = new Date(`${row.single_date}T00:00:00`);
                if (d < start || d > end || isWeekend(d)) return 0;
                return isHalf ? 0.5 : 1;
            }

            if (!row.from_date || !row.to_date) return 0;
            let cur = new Date(`${row.from_date}T00:00:00`);
            const to = new Date(`${row.to_date}T00:00:00`);
            let count = 0;
            while (cur <= to) {
                if (cur >= start && cur <= end && !isWeekend(cur)) count += 1;
                cur.setDate(cur.getDate() + 1);
            }
            return count;
        }

        function renderDeptBars(targetEl, rows, type) {
            targetEl.innerHTML = "";
            if (!rows.length) {
                targetEl.innerHTML = '<div class="empty-line">No department data found.</div>';
                return;
            }

            const topVal = rows[0].value;
            const lowVal = rows[rows.length - 1].value;
            const maxVal = Math.max(...rows.map((r) => r.value), 1);

            targetEl.innerHTML = rows.map((r) => {
                const width = Math.max((r.value / maxVal) * 100, 2);
                let tag = '<span class="tag na">-</span>';
                if (r.value === topVal) tag = '<span class="tag high">Highest</span>';
                else if (r.value === lowVal) tag = '<span class="tag low">Lowest</span>';

                const valueText = type === "attendance" ? `${r.value.toFixed(1)}%` : `${r.value.toFixed(1)} days`;
                const fillClass = type === "attendance" ? "chart-fill-attendance" : "chart-fill-leave";
                return `<div class="chart-row"><div class="chart-dept">${r.department}</div><div class="chart-track"><div class="${fillClass}" style="width:${width}%;"></div></div><div class="chart-value">${valueText}</div><div>${tag}</div></div>`;
            }).join("");
        }

        async function loadRoleDistribution() {
            const { data: profiles, error } = await withTenant(client.from("profiles").select("role"), companyId);
            if (error) throw error;

            let admins = 0, managers = 0, employees = 0;
            (profiles || []).forEach((p) => {
                const r = String(p.role || "").trim().toLowerCase();
                if (r === "admin") admins += 1;
                else if (r === "manager") managers += 1;
                else if (r === "employee") employees += 1;
            });

            roleAdminEl.textContent = admins;
            roleManagerEl.textContent = managers;
            roleEmployeeEl.textContent = employees;
        }

        async function loadDepartmentCharts() {
            const { year, monthIdx } = parseMonthValue(monthInput.value);
            const total = daysInMonth(year, monthIdx);
            const start = new Date(year, monthIdx, 1);
            const end = new Date(year, monthIdx, total);
            const now = new Date();

            const profilesQ = await withTenant(client.from("profiles").select("id,department,role").eq("role", "employee"), companyId);
            if (profilesQ.error) throw profilesQ.error;
            const employees = (profilesQ.data || []).filter((e) => e.department);
            if (!employees.length) {
                renderDeptBars(deptAttendanceEl, [], "attendance");
                renderDeptBars(deptLeaveEl, [], "leave");
                return;
            }

            const ids = employees.map((e) => e.id);
            const attendanceQ = await withTenant(client
                .from("attendance")
                .select("user_id,date,status,check_in")
                .in("user_id", ids)
                .gte("date", toDateKey(start))
                .lte("date", toDateKey(end)), companyId);
            if (attendanceQ.error) throw attendanceQ.error;

            const leaveQ = await withTenant(client
                .from("leave_requests")
                .select("user_id,single_date,from_date,to_date,status,time_slot,days_count")
                .in("user_id", ids)
                .or(`single_date.gte.${toDateKey(start)},from_date.lte.${toDateKey(end)}`), companyId);
            if (leaveQ.error) throw leaveQ.error;

            const attendanceByUser = new Map();
            (attendanceQ.data || []).forEach((r) => {
                if (!attendanceByUser.has(r.user_id)) attendanceByUser.set(r.user_id, []);
                attendanceByUser.get(r.user_id).push(r);
            });

            const leaveByUser = new Map();
            (leaveQ.data || []).forEach((r) => {
                if (!leaveByUser.has(r.user_id)) leaveByUser.set(r.user_id, []);
                leaveByUser.get(r.user_id).push(r);
            });

            const dept = new Map();
            employees.forEach((emp) => {
                if (!dept.has(emp.department)) dept.set(emp.department, { working: 0, presentEq: 0, leaveDays: 0 });
                const d = dept.get(emp.department);

                const map = buildAttendanceMap(attendanceByUser.get(emp.id) || []);
                const leaves = enumerateLeaveDates(leaveByUser.get(emp.id) || [], start, end);

                for (let day = 1; day <= total; day++) {
                    const x = new Date(year, monthIdx, day);
                    const key = toDateKey(x);
                    if (isWeekend(x) || x > now || leaves.full.has(key)) continue;
                    d.working += 1;
                    const st = map.get(key);
                    if (st === "present") d.presentEq += 1;
                    else if (st === "warning" || leaves.half.has(key)) d.presentEq += 0.5;
                }

                (leaveByUser.get(emp.id) || []).forEach((row) => {
                    d.leaveDays += overlapLeaveDays(row, start, end);
                });
            });

            const attendanceRows = Array.from(dept.entries()).map(([department, v]) => ({
                department,
                value: v.working > 0 ? (v.presentEq / v.working) * 100 : 0
            })).sort((a, b) => b.value - a.value);

            const leaveRows = Array.from(dept.entries()).map(([department, v]) => ({
                department,
                value: v.leaveDays
            })).sort((a, b) => b.value - a.value);

            renderDeptBars(deptAttendanceEl, attendanceRows, "attendance");
            renderDeptBars(deptLeaveEl, leaveRows, "leave");
        }

        async function refresh() {
            try {
                setState("Loading admin reports...", false);
                await Promise.all([loadRoleDistribution(), loadDepartmentCharts()]);
                setState("Admin reports updated.", false);
            } catch (e) {
                console.error(e);
                setState(`Failed to load admin reports: ${e.message || "Unknown error"}`, true);
            }
        }

        monthInput.addEventListener("change", refresh);
        await refresh();
    }

    async function init() {
        try {
            const client = getClient();
            await Promise.all([initEmployeeReports(client), initManagerReports(client), initAdminReports(client)]);
        } catch (e) {
            console.error("Reports init error:", e);
        }
    }

    document.addEventListener("DOMContentLoaded", init);
})();
