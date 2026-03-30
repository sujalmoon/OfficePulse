(function () {
    const path = window.location.pathname;
    if (!path.includes('/super-admin/')) return;

    const client = typeof supabaseClient !== 'undefined' ? supabaseClient : null;
    const STATUS_ORDER = ['active', 'trial', 'suspended'];

    function requireClient() {
        if (!client) throw new Error('Supabase client is not available.');
        return client;
    }

    async function requireSuperAdmin() {
        const { user, profile } = await window.getCurrentSessionProfile();
        if (!user || !profile) {
            window.location.href = '../index.html';
            throw new Error('Not authenticated.');
        }
        if (String(profile.role || '').toLowerCase() !== 'super_admin') {
            window.location.href = '../index.html';
            throw new Error('Super admin access required.');
        }
        return { user, profile };
    }

    function slugify(value) {
        return String(value || '')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 80);
    }

    function normalizeCompanyCode(value) {
        return String(value || '')
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9_-]+/g, '')
            .slice(0, 30);
    }

    function formatDate(value) {
        if (!value) return 'N/A';
        return new Date(value).toLocaleDateString(undefined, {
            year: 'numeric',
            month: 'short',
            day: 'numeric'
        });
    }

    function statusBadge(status) {
        const safeStatus = String(status || 'trial').toLowerCase();
        return `<span class="status-badge ${safeStatus}">${safeStatus}</span>`;
    }

    async function logoutSuperAdmin() {
        try {
            if (client) {
                await client.auth.signOut();
            }
        } catch (error) {
            console.error('Sign out failed:', error);
        } finally {
            if (typeof window.clearSessionProfileCache === 'function') {
                window.clearSessionProfileCache();
            }
            window.location.href = 'login.html';
        }
    }

    async function fetchCompanies() {
        const sb = requireClient();
        const { data, error } = await sb
            .from('companies')
            .select('id,name,slug,company_code,status,created_at,updated_at,primary_admin_id')
            .order('created_at', { ascending: false });
        if (error) throw error;
        return data || [];
    }

    async function fetchProfiles() {
        const sb = requireClient();
        const { data, error } = await sb
            .from('profiles')
            .select('id,full_name,email,role,department,company_id')
            .order('full_name', { ascending: true });
        if (error) throw error;
        return data || [];
    }

    function buildCompanyMetrics(companies, profiles) {
        const profilesByCompany = new Map();
        profiles.forEach((profile) => {
            if (!profile.company_id) return;
            if (!profilesByCompany.has(profile.company_id)) profilesByCompany.set(profile.company_id, []);
            profilesByCompany.get(profile.company_id).push(profile);
        });

        const profileById = new Map(profiles.map((profile) => [profile.id, profile]));

        const metrics = companies.map((company) => {
            const companyProfiles = profilesByCompany.get(company.id) || [];
            const admins = companyProfiles.filter((profile) => profile.role === 'admin');
            const departments = Array.from(new Set(companyProfiles.map((profile) => profile.department).filter(Boolean))).sort();
            const roleCounts = companyProfiles.reduce((acc, profile) => {
                const key = String(profile.role || 'unknown').toLowerCase();
                acc[key] = (acc[key] || 0) + 1;
                return acc;
            }, { super_admin: 0, admin: 0, manager: 0, employee: 0 });

            const primaryAdmin = company.primary_admin_id ? profileById.get(company.primary_admin_id) : null;

            return {
                company,
                profiles: companyProfiles,
                admins,
                departments,
                roleCounts,
                totalUsers: companyProfiles.length,
                totalDepartments: departments.length,
                primaryAdmin
            };
        });

        return {
            metrics,
            profilesByCompany,
            profileById
        };
    }

    function setText(id, value) {
        const element = document.getElementById(id);
        if (element) element.textContent = value;
    }

    function openModal(id) {
        const modal = document.getElementById(id);
        if (modal) modal.style.display = 'flex';
    }

    function closeModal(id) {
        const modal = document.getElementById(id);
        if (modal) modal.style.display = 'none';
    }

    function ensureModalWiring() {
        document.querySelectorAll('[data-close-modal]').forEach((button) => {
            button.addEventListener('click', () => closeModal(button.getAttribute('data-close-modal')));
        });

        document.querySelectorAll('[data-super-admin-logout]').forEach((link) => {
            link.addEventListener('click', async (event) => {
                event.preventDefault();
                await logoutSuperAdmin();
            });
        });

        window.addEventListener('click', (event) => {
            if (event.target.classList && event.target.classList.contains('modal')) {
                event.target.style.display = 'none';
            }
        });
    }

    async function initDashboardPage() {
        if (!document.getElementById('superAdminDashboard')) return;
        await requireSuperAdmin();
        ensureModalWiring();

        const [companies, profiles] = await Promise.all([fetchCompanies(), fetchProfiles()]);
        const activeCompanies = companies.filter((company) => company.status === 'active').length;
        const trialCompanies = companies.filter((company) => company.status === 'trial').length;
        const suspendedCompanies = companies.filter((company) => company.status === 'suspended').length;
        const metrics = buildCompanyMetrics(companies, profiles).metrics;
        const companiesWithAdmins = metrics.filter((metric) => metric.admins.length > 0).length;

        setText('totalCompaniesValue', companies.length);
        setText('activeCompaniesValue', activeCompanies);
        setText('trialCompaniesValue', trialCompanies);
        setText('suspendedCompaniesValue', suspendedCompanies);
        setText('totalUsersValue', profiles.length);
        setText('managedCompaniesValue', companiesWithAdmins);

        const recentCompanies = [...companies]
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
            .slice(0, 5);

        const recentTarget = document.getElementById('recentCompaniesList');
        if (recentTarget) {
            if (!recentCompanies.length) {
                recentTarget.innerHTML = '<p class="empty-copy">No companies available yet.</p>';
            } else {
                recentTarget.innerHTML = recentCompanies.map((company) => `
                    <div class="stacked-item">
                        <div class="title">${company.name}</div>
                        <div class="sub">${company.company_code || company.slug} • ${formatDate(company.created_at)} • ${String(company.status || 'trial').toUpperCase()}</div>
                    </div>
                `).join('');
            }
        }

        const snapshotTarget = document.getElementById('platformSnapshotList');
        if (snapshotTarget) {
            snapshotTarget.innerHTML = STATUS_ORDER.map((status) => {
                const count = companies.filter((company) => company.status === status).length;
                return `
                    <div class="info-row">
                        <span class="label">${status.charAt(0).toUpperCase() + status.slice(1)} Companies</span>
                        <span class="value">${count}</span>
                    </div>
                `;
            }).join('');
        }
    }

    async function initCompaniesPage() {
        if (!document.getElementById('superAdminCompaniesPage')) return;
        await requireSuperAdmin();
        ensureModalWiring();

        const searchInput = document.getElementById('companySearch');
        const statusFilter = document.getElementById('companyStatusFilter');
        const tbody = document.getElementById('companiesTableBody');
        const createForm = document.getElementById('createCompanyForm');
        const editForm = document.getElementById('editCompanyForm');
        const createButton = document.getElementById('openCreateCompany');
        const refreshButton = document.getElementById('refreshCompanies');

        let state = { companies: [], profiles: [], metrics: [] };

        async function refresh() {
            const [companies, profiles] = await Promise.all([fetchCompanies(), fetchProfiles()]);
            const metricsState = buildCompanyMetrics(companies, profiles);
            state = { companies, profiles, metrics: metricsState.metrics };
            render();
        }

        function getVisibleRows() {
            const term = String(searchInput?.value || '').trim().toLowerCase();
            const status = String(statusFilter?.value || 'all');

            return state.metrics.filter((metric) => {
                const company = metric.company;
                const matchesTerm = !term ||
                    String(company.name || '').toLowerCase().includes(term) ||
                    String(company.company_code || '').toLowerCase().includes(term) ||
                    String(company.slug || '').toLowerCase().includes(term) ||
                    String(metric.primaryAdmin?.full_name || '').toLowerCase().includes(term) ||
                    String(metric.primaryAdmin?.email || '').toLowerCase().includes(term);

                const matchesStatus = status === 'all' || company.status === status;
                return matchesTerm && matchesStatus;
            });
        }

        function fillEditAdminOptions(companyId, selectedId) {
            const select = document.getElementById('editPrimaryAdmin');
            if (!select) return;
            const admins = state.profiles.filter((profile) => profile.company_id === companyId && profile.role === 'admin');
            select.innerHTML = '<option value="">Unassigned</option>' + admins.map((admin) => `
                <option value="${admin.id}" ${admin.id === selectedId ? 'selected' : ''}>${admin.full_name} (${admin.email})</option>
            `).join('');
        }

        function render() {
            const visibleRows = getVisibleRows();
            setText('companiesCountBadge', `${visibleRows.length} companies`);

            if (!tbody) return;
            if (!visibleRows.length) {
                tbody.innerHTML = '<tr><td colspan="8"><div class="empty-state"><p class="empty-state-title">No companies found</p><p class="empty-state-description">Try changing the search term or status filter.</p></div></td></tr>';
                return;
            }

            tbody.innerHTML = visibleRows.map((metric) => {
                const company = metric.company;
                return `
                    <tr>
                        <td>
                            <a class="super-company-link" href="company-detail.html?id=${company.id}">${company.name}</a>
                        </td>
                        <td>${company.company_code || 'N/A'}</td>
                        <td>${statusBadge(company.status)}</td>
                        <td>${formatDate(company.created_at)}</td>
                        <td>${metric.primaryAdmin ? `${metric.primaryAdmin.full_name}<br><span class="text-muted">${metric.primaryAdmin.email}</span>` : 'Unassigned'}</td>
                        <td>${metric.totalUsers}</td>
                        <td>${metric.totalDepartments}</td>
                        <td>
                            <div class="super-table-actions">
                                <button class="btn-secondary" data-action="edit" data-company-id="${company.id}">Edit</button>
                                <button class="btn-secondary" data-action="toggle-status" data-company-id="${company.id}">
                                    ${company.status === 'suspended' ? 'Activate' : 'Suspend'}
                                </button>
                                <button class="btn-danger-soft" data-action="delete" data-company-id="${company.id}">Delete</button>
                            </div>
                        </td>
                    </tr>
                `;
            }).join('');

            tbody.querySelectorAll('[data-action="edit"]').forEach((button) => {
                button.addEventListener('click', () => {
                    const company = state.companies.find((item) => item.id === button.dataset.companyId);
                    if (!company) return;
                    document.getElementById('editCompanyId').value = company.id;
                    document.getElementById('editCompanyName').value = company.name || '';
                    document.getElementById('editCompanyCode').value = company.company_code || '';
                    document.getElementById('editCompanyStatus').value = company.status || 'trial';
                    fillEditAdminOptions(company.id, company.primary_admin_id || '');
                    openModal('editCompanyModal');
                });
            });

            tbody.querySelectorAll('[data-action="toggle-status"]').forEach((button) => {
                button.addEventListener('click', async () => {
                    const company = state.companies.find((item) => item.id === button.dataset.companyId);
                    if (!company) return;
                    const nextStatus = company.status === 'suspended' ? 'active' : 'suspended';
                    const confirmed = window.confirm(`Change ${company.name} to ${nextStatus}?`);
                    if (!confirmed) return;

                    const { error } = await requireClient()
                        .from('companies')
                        .update({ status: nextStatus, updated_at: new Date().toISOString() })
                        .eq('id', company.id);
                    if (error) {
                        alert(`Status update failed: ${error.message}`);
                        return;
                    }
                    await refresh();
                });
            });

            tbody.querySelectorAll('[data-action="delete"]').forEach((button) => {
                button.addEventListener('click', async () => {
                    const company = state.companies.find((item) => item.id === button.dataset.companyId);
                    if (!company) return;
                    const confirmation = prompt(`Type ${company.company_code || company.slug} to delete ${company.name}.`);
                    if (confirmation !== (company.company_code || company.slug)) return;

                    const { error } = await requireClient()
                        .from('companies')
                        .delete()
                        .eq('id', company.id);
                    if (error) {
                        alert(`Delete failed: ${error.message}`);
                        return;
                    }
                    await refresh();
                });
            });
        }

        createButton?.addEventListener('click', () => openModal('createCompanyModal'));
        refreshButton?.addEventListener('click', refresh);
        searchInput?.addEventListener('input', render);
        statusFilter?.addEventListener('change', render);

        const sendCompanyOtpBtn = document.getElementById('sendCompanyOtpBtn');
        sendCompanyOtpBtn?.addEventListener('click', async () => {
            const email = document.getElementById('createCompanyEmail').value.trim();
            if (!email) { alert('Enter an email first.'); return; }
            sendCompanyOtpBtn.disabled = true;
            sendCompanyOtpBtn.textContent = 'Sending...';
            const { error } = await requireClient().auth.signInWithOtp({
                email,
                options: { shouldCreateUser: true }
            });
            if (error) {
                alert('Failed to send code: ' + error.message);
                sendCompanyOtpBtn.disabled = false;
                sendCompanyOtpBtn.textContent = 'Send OTP';
                return;
            }
            alert('Verification code sent! Check the email inbox.');
            let timeLeft = 60;
            const timer = setInterval(() => {
                if (timeLeft <= 0) {
                    clearInterval(timer);
                    sendCompanyOtpBtn.disabled = false;
                    sendCompanyOtpBtn.textContent = 'Send OTP';
                } else {
                    sendCompanyOtpBtn.textContent = `Retry (${timeLeft--}s)`;
                }
            }, 1000);
        });

        createForm?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const formData = new FormData(createForm);
            const name = String(formData.get('name') || '').trim();
            const companyCode = normalizeCompanyCode(formData.get('company_code'));
            const status = String(formData.get('status') || 'trial').trim().toLowerCase();
            const slug = slugify(companyCode || name);
            const email = String(formData.get('email') || '').trim();
            const token = String(formData.get('otp_code') || '').trim();

            if (!name || !slug) {
                alert('Company name and company code are required.');
                return;
            }
            if (!email || !token) {
                alert('Email and OTP code are required.');
                return;
            }

            const submitBtn = createForm.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Verifying code...';

            try {
                // Save super admin session before OTP verification switches it
                const { data: { session: superAdminSession } } = await requireClient().auth.getSession();

                const { error: otpError } = await requireClient().auth.verifyOtp({
                    email, token, type: 'email'
                });
                if (otpError) throw otpError;

                // Restore super admin session
                await requireClient().auth.setSession({
                    access_token: superAdminSession.access_token,
                    refresh_token: superAdminSession.refresh_token
                });
                window.clearSessionProfileCache();

                submitBtn.textContent = 'Creating...';
                const payload = {
                    name,
                    company_code: companyCode,
                    slug,
                    status,
                    updated_at: new Date().toISOString()
                };

                const { error } = await requireClient()
                    .from('companies')
                    .insert([payload]);
                if (error) throw error;

                createForm.reset();
                closeModal('createCompanyModal');
                await refresh();
            } catch (err) {
                alert('Error: ' + err.message);
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create Company';
            }
        });

        editForm?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const formData = new FormData(editForm);
            const companyId = String(formData.get('company_id') || '');
            const name = String(formData.get('name') || '').trim();
            const companyCode = normalizeCompanyCode(formData.get('company_code'));
            const status = String(formData.get('status') || 'trial').trim().toLowerCase();
            const primaryAdminId = String(formData.get('primary_admin_id') || '').trim() || null;

            if (!companyId || !name) {
                alert('Company id and name are required.');
                return;
            }

            const payload = {
                name,
                company_code: companyCode,
                slug: slugify(companyCode || name),
                status,
                primary_admin_id: primaryAdminId,
                updated_at: new Date().toISOString()
            };

            const { error } = await requireClient()
                .from('companies')
                .update(payload)
                .eq('id', companyId);
            if (error) {
                alert(`Company update failed: ${error.message}`);
                return;
            }

            closeModal('editCompanyModal');
            await refresh();
        });

        // Toggle create admin section
        document.getElementById('toggleCreateAdminInEdit')?.addEventListener('click', () => {
            const section = document.getElementById('createAdminInEditSection');
            if (section) section.style.display = section.style.display === 'none' ? 'block' : 'none';
        });

        // Send OTP for new admin in edit modal
        document.getElementById('sendEditAdminOtpBtn')?.addEventListener('click', async () => {
            const email = document.getElementById('editAdminEmail').value.trim();
            if (!email) { alert('Enter an email first.'); return; }
            const btn = document.getElementById('sendEditAdminOtpBtn');
            btn.disabled = true;
            btn.textContent = 'Sending...';
            const { error } = await requireClient().auth.signInWithOtp({
                email, options: { shouldCreateUser: true }
            });
            if (error) {
                alert('OTP send failed: ' + error.message);
                btn.disabled = false;
                btn.textContent = 'Send OTP';
                return;
            }
            alert('OTP sent! Check the email inbox.');
            let timeLeft = 60;
            const timer = setInterval(() => {
                if (timeLeft <= 0) {
                    clearInterval(timer);
                    btn.disabled = false;
                    btn.textContent = 'Send OTP';
                } else {
                    btn.textContent = `Retry (${timeLeft--}s)`;
                }
            }, 1000);
        });

        // Create admin from edit modal
        document.getElementById('createAdminInEditBtn')?.addEventListener('click', async () => {
            const companyId = document.getElementById('editCompanyId').value.trim();
            const email = document.getElementById('editAdminEmail').value.trim();
            const token = document.getElementById('editAdminOtp').value.trim();
            const fullName = document.getElementById('editAdminFullName').value.trim();
            const password = document.getElementById('editAdminPassword').value;

            if (!companyId || !email || !token || !fullName || !password) {
                alert('All fields are required to create an admin.');
                return;
            }

            const btn = document.getElementById('createAdminInEditBtn');
            btn.disabled = true;
            btn.textContent = 'Verifying OTP...';

            try {
                const { data: { session: superAdminSession } } = await requireClient().auth.getSession();

                const { data: authData, error: otpError } = await requireClient().auth.verifyOtp({
                    email, token, type: 'email'
                });
                if (otpError) throw otpError;

                btn.textContent = 'Setting password...';
                const { error: pwError } = await requireClient().auth.updateUser({ password });
                if (pwError) throw pwError;

                // Restore super admin session before inserting profile
                await requireClient().auth.setSession({
                    access_token: superAdminSession.access_token,
                    refresh_token: superAdminSession.refresh_token
                });
                window.clearSessionProfileCache();

                btn.textContent = 'Creating profile...';
                const { error: profileError } = await requireClient().from('profiles').insert([{
                    id: authData.user.id,
                    email,
                    full_name: fullName,
                    role: 'admin',
                    company_id: companyId
                }]);
                if (profileError) throw profileError;

                alert('Admin created successfully!');
                // Clear the create admin fields
                document.getElementById('editAdminFullName').value = '';
                document.getElementById('editAdminEmail').value = '';
                document.getElementById('editAdminOtp').value = '';
                document.getElementById('editAdminPassword').value = '';
                document.getElementById('createAdminInEditSection').style.display = 'none';

                // Refresh so new admin appears in the Primary Admin dropdown
                await refresh();
                // Re-populate the primary admin dropdown for this company
                fillEditAdminOptions(companyId, document.getElementById('editPrimaryAdmin').value);
            } catch (err) {
                alert('Error: ' + err.message);
            } finally {
                btn.disabled = false;
                btn.textContent = 'Create Admin';
            }
        });

        await refresh();
    }

    async function initCompanyDetailPage() {
        if (!document.getElementById('superAdminCompanyDetailPage')) return;
        await requireSuperAdmin();
        ensureModalWiring();

        const params = new URLSearchParams(window.location.search);
        const companyId = params.get('id');
        if (!companyId) {
            const target = document.getElementById('companyDetailShell');
            if (target) {
                target.innerHTML = '<div class="super-panel"><p class="empty-copy">No company selected. Go back to the companies page and choose one company.</p></div>';
            }
            return;
        }

        const [companies, profiles] = await Promise.all([fetchCompanies(), fetchProfiles()]);
        const metricsState = buildCompanyMetrics(companies, profiles);
        const metric = metricsState.metrics.find((item) => item.company.id === companyId);
        if (!metric) {
            const target = document.getElementById('companyDetailShell');
            if (target) {
                target.innerHTML = '<div class="super-panel"><p class="empty-copy">Company not found or no longer available.</p></div>';
            }
            return;
        }

        const company = metric.company;
        document.title = `${company.name} - OfficePulse`;
        setText('detailCompanyName', company.name);
        setText('detailCompanyCode', company.company_code || company.slug || 'N/A');
        setText('detailCreatedAt', formatDate(company.created_at));
        setText('detailTotalUsers', metric.totalUsers);
        setText('detailTotalDepartments', metric.totalDepartments);
        setText('detailAdminCount', metric.admins.length);
        setText('detailManagerCount', metric.roleCounts.manager || 0);
        setText('detailEmployeeCount', metric.roleCounts.employee || 0);

        const statusTarget = document.getElementById('detailStatus');
        if (statusTarget) statusTarget.innerHTML = statusBadge(company.status);

        const primaryAdminTarget = document.getElementById('detailPrimaryAdmin');
        if (primaryAdminTarget) {
            primaryAdminTarget.innerHTML = metric.primaryAdmin
                ? `<div class="stacked-item"><div class="title">${metric.primaryAdmin.full_name}</div><div class="sub">${metric.primaryAdmin.email}</div></div>`
                : '<p class="empty-copy">No primary admin assigned.</p>';
        }

        const adminListTarget = document.getElementById('detailAdminsList');
        if (adminListTarget) {
            if (!metric.admins.length) {
                adminListTarget.innerHTML = '<p class="empty-copy">No company admins found.</p>';
            } else {
                adminListTarget.innerHTML = metric.admins.map((admin) => `
                    <div class="stacked-item">
                        <div class="title">${admin.full_name}</div>
                        <div class="sub">${admin.email}</div>
                    </div>
                `).join('');
            }
        }

        const departmentsTarget = document.getElementById('detailDepartmentsList');
        if (departmentsTarget) {
            if (!metric.departments.length) {
                departmentsTarget.innerHTML = '<p class="empty-copy">No departments assigned yet.</p>';
            } else {
                departmentsTarget.innerHTML = metric.departments.map((department) => `
                    <div class="stacked-item">
                        <div class="title">${department}</div>
                    </div>
                `).join('');
            }
        }

        const toggleButton = document.getElementById('toggleCompanyStatus');
        if (toggleButton) {
            toggleButton.textContent = company.status === 'suspended' ? 'Activate Company' : 'Suspend Company';
            toggleButton.addEventListener('click', async () => {
                const nextStatus = company.status === 'suspended' ? 'active' : 'suspended';
                const confirmed = window.confirm(`Change ${company.name} to ${nextStatus}?`);
                if (!confirmed) return;
                const { error } = await requireClient()
                    .from('companies')
                    .update({ status: nextStatus, updated_at: new Date().toISOString() })
                    .eq('id', company.id);
                if (error) {
                    alert(`Status update failed: ${error.message}`);
                    return;
                }
                window.location.reload();
            });
        }

        const editButton = document.getElementById('openDetailEditCompany');
        if (editButton) {
            editButton.addEventListener('click', () => {
                document.getElementById('detailEditCompanyId').value = company.id;
                document.getElementById('detailEditCompanyName').value = company.name || '';
                document.getElementById('detailEditCompanyCode').value = company.company_code || '';
                document.getElementById('detailEditCompanyStatus').value = company.status || 'trial';

                const select = document.getElementById('detailEditPrimaryAdmin');
                if (select) {
                    select.innerHTML = '<option value="">Unassigned</option>' + metric.admins.map((admin) => `
                        <option value="${admin.id}" ${admin.id === company.primary_admin_id ? 'selected' : ''}>${admin.full_name} (${admin.email})</option>
                    `).join('');
                }

                openModal('detailEditCompanyModal');
            });
        }

        const deleteButton = document.getElementById('deleteCompanyButton');
        if (deleteButton) {
            deleteButton.addEventListener('click', async () => {
                const confirmation = prompt(`Type ${company.company_code || company.slug} to delete ${company.name}.`);
                if (confirmation !== (company.company_code || company.slug)) return;

                const { error } = await requireClient()
                    .from('companies')
                    .delete()
                    .eq('id', company.id);
                if (error) {
                    alert(`Delete failed: ${error.message}`);
                    return;
                }
                window.location.href = 'companies.html';
            });
        }

        const openCreateAdminBtn = document.getElementById('openCreateAdminModal');
        openCreateAdminBtn?.addEventListener('click', () => openModal('createAdminModal'));

        const sendAdminOtpBtn = document.getElementById('sendAdminOtpBtn');
        sendAdminOtpBtn?.addEventListener('click', async () => {
            const email = document.getElementById('adminEmail').value.trim();
            if (!email) { alert('Enter an email first.'); return; }
            sendAdminOtpBtn.disabled = true;
            sendAdminOtpBtn.textContent = 'Sending...';
            const { error } = await requireClient().auth.signInWithOtp({
                email,
                options: { shouldCreateUser: true }
            });
            if (error) {
                alert('OTP send failed: ' + error.message);
                sendAdminOtpBtn.disabled = false;
                sendAdminOtpBtn.textContent = 'Send OTP';
                return;
            }
            alert('OTP sent! Check the email inbox.');
            let timeLeft = 60;
            const timer = setInterval(() => {
                if (timeLeft <= 0) {
                    clearInterval(timer);
                    sendAdminOtpBtn.disabled = false;
                    sendAdminOtpBtn.textContent = 'Send OTP';
                } else {
                    sendAdminOtpBtn.textContent = `Retry (${timeLeft--}s)`;
                }
            }, 1000);
        });

        const createAdminForm = document.getElementById('createAdminForm');
        createAdminForm?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const submitBtn = createAdminForm.querySelector('button[type="submit"]');
            const email = document.getElementById('adminEmail').value.trim();
            const token = document.getElementById('adminOtp').value.trim();
            const fullName = document.getElementById('adminFullName').value.trim();
            const password = document.getElementById('adminPassword').value;

            submitBtn.disabled = true;
            submitBtn.textContent = 'Verifying OTP...';
            try {
                const { data: authData, error: otpError } = await requireClient().auth.verifyOtp({
                    email, token, type: 'email'
                });
                if (otpError) throw otpError;

                submitBtn.textContent = 'Setting password...';
                const { error: pwError } = await requireClient().auth.updateUser({ password });
                if (pwError) throw pwError;

                submitBtn.textContent = 'Creating profile...';
                const { error: profileError } = await requireClient().from('profiles').insert([{
                    id: authData.user.id,
                    email,
                    full_name: fullName,
                    role: 'admin',
                    company_id: companyId
                }]);
                if (profileError) throw profileError;

                alert('Admin created successfully!');
                createAdminForm.reset();
                closeModal('createAdminModal');
                window.location.reload();
            } catch (err) {
                alert('Error: ' + err.message);
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create Admin';
            }
        });

        const detailEditForm = document.getElementById('detailEditCompanyForm');
        detailEditForm?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const formData = new FormData(detailEditForm);
            const payload = {
                name: String(formData.get('name') || '').trim(),
                company_code: normalizeCompanyCode(formData.get('company_code')),
                status: String(formData.get('status') || 'trial').trim().toLowerCase(),
                primary_admin_id: String(formData.get('primary_admin_id') || '').trim() || null,
                updated_at: new Date().toISOString()
            };
            payload.slug = slugify(payload.company_code || payload.name);

            const { error } = await requireClient()
                .from('companies')
                .update(payload)
                .eq('id', String(formData.get('company_id') || ''));
            if (error) {
                alert(`Company update failed: ${error.message}`);
                return;
            }

            closeModal('detailEditCompanyModal');
            window.location.reload();
        });
    }

    document.addEventListener('DOMContentLoaded', async () => {
        try {
            await Promise.all([
                initDashboardPage(),
                initCompaniesPage(),
                initCompanyDetailPage()
            ]);
        } catch (error) {
            console.error('Super admin init error:', error);
        }
    });
})();
