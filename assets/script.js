/*
╔══════════════════════════════════════════════════════════════════════════════╗
║                          OFFICEPULSE ATTENDANCE SYSTEM                        ║
║                                                                               ║
║  Description: Photo + GPS attendance system                                  ║
║  Features: Webcam capture, GPS tracking, OTP verification, role-based auth   ║
║  Author: OfficePulse Team                                                    ║
╚══════════════════════════════════════════════════════════════════════════════╝
*/

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 1: GLOBAL VARIABLES & CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════

// Supabase Configuration
const supabaseUrl = "https://oytlacawmcctwetutjif.supabase.co";
const supabaseKey = "sb_publishable_z4ymRwxP9F4IsKvMuCOOKQ_LfnW9ii5"; 
const supabaseClient = supabase.createClient(supabaseUrl, supabaseKey);

// Attendance State
let webcamRunning = false;
let currentAction = "";         // "Check-In" or "Check-Out"
let userCoords = { lat: null, lng: null, address: null };
let sessionProfilePromise = null;

function clearSessionProfileCache() {
    sessionProfilePromise = null;
}

async function getCurrentSessionProfile(forceRefresh = false) {
    if (forceRefresh || !sessionProfilePromise) {
        sessionProfilePromise = (async () => {
            const { data: { user }, error: userError } = await supabaseClient.auth.getUser();
            if (userError) throw userError;
            if (!user) return { user: null, profile: null };

            const { data: profile, error: profileError } = await supabaseClient
                .from('profiles')
                .select('*')
                .eq('id', user.id)
                .single();

            if (profileError) throw profileError;
            return { user, profile };
        })().catch((error) => {
            clearSessionProfileCache();
            throw error;
        });
    }

    return sessionProfilePromise;
}

function requireCompanyId(profile) {
    const companyId = profile?.company_id;
    if (!companyId) {
        throw new Error('Your profile is not linked to a company yet.');
    }
    return companyId;
}

function withCompanyScope(query, companyId) {
    return query.eq('company_id', companyId);
}

function buildStoragePath(companyId, category, fileName) {
    return `companies/${companyId}/${category}/${fileName}`;
}

function isSuperAdminRole(role) {
    return String(role || '').trim().toLowerCase() === 'super_admin';
}


// ═══════════════════════════════════════════════════════════════════════════
// SECTION 2: UI HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

function showSection(sectionId) {
    document.querySelectorAll('.section').forEach(sec => {
        sec.classList.remove('active');
        sec.style.display = 'none'; 
    });
    const activeSection = document.getElementById(sectionId);
    if (activeSection) {
        activeSection.classList.add('active');
        activeSection.style.display = 'block';
    }
}

function showModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.style.display = "block";
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.style.display = "none";
}

function toggleProfileMenu() {
    const dropdown = document.getElementById('profileDropdown');
    if (dropdown) dropdown.classList.toggle('show');
}


// ═══════════════════════════════════════════════════════════════════════════
// SECTION 3: ADMIN - PROFILE MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════════

async function fetchProfiles() {
    const tableBody = document.getElementById("profilesTableBody");
    if (!tableBody) return;

    const { profile: sessionProfile } = await getCurrentSessionProfile();
    const companyId = requireCompanyId(sessionProfile);

    const { data: profiles, error } = await withCompanyScope(
        supabaseClient
            .from('profiles')
            .select('id, full_name, email, role, shift_start, shift_end, profile_photo_url'),
        companyId
    );
    
    if (error) return console.error("Fetch Error:", error.message);

    tableBody.innerHTML = profiles.map(p => `
        <tr>
            <td><img src="${p.profile_photo_url || 'https://ui-avatars.com/api/?name='+p.full_name}" style="width:40px; height:40px; border-radius:50%; object-fit:cover;"></td>
            <td>${p.full_name}</td>
            <td>${p.email}</td>
            <td><span class="badge ${p.role}">${p.role}</span></td>
            <td>${p.shift_start || '--:--'}</td>
            <td>${p.shift_end || '--:--'}</td>
            <td>
                <button class="btn-edit" onclick="editProfile('${p.id}')">Edit</button>
                <button class="btn-delete" onclick="deleteProfile('${p.id}')" style="color:red; margin-left:10px;">Delete</button>
            </td>
        </tr>
    `).join('');
}

async function editProfile(id) {
    const { profile: sessionProfile } = await getCurrentSessionProfile();
    const companyId = requireCompanyId(sessionProfile);

    const { data: profile, error } = await withCompanyScope(
        supabaseClient
            .from('profiles')
            .select('*')
            .eq('id', id),
        companyId
    ).single();
    
    if (error) return alert("Error: " + error.message);

    document.getElementById('editUserId').value = profile.id;
    document.getElementById('editUsername').value = profile.full_name;
    document.getElementById('editRole').value = profile.role;
    document.getElementById('editTimeIn').value = profile.shift_start;
    document.getElementById('editTimeOut').value = profile.shift_end;
    
    const deptField = document.getElementById('editDepartment');
    if (deptField) deptField.value = profile.department || '';

    const preview = document.getElementById('editPhotoPreview');
    if (preview) preview.src = profile.profile_photo_url || `https://ui-avatars.com/api/?name=${profile.full_name}`;
    
    showModal('editProfile');
}

async function deleteProfile(id) {
    if (!confirm("Permanently delete this user? This will also delete all their attendance and leave records.")) return;
    
    try {
        const { profile: sessionProfile } = await getCurrentSessionProfile();
        const companyId = requireCompanyId(sessionProfile);

        // Delete leave requests where user is the requester
        await withCompanyScope(
            supabaseClient.from('leave_requests').delete().eq('user_id', id),
            companyId
        );
        
        // Update leave requests where user is the approver (set to null)
        await withCompanyScope(
            supabaseClient.from('leave_requests').update({ approved_by: null }).eq('approved_by', id),
            companyId
        );
        
        // Delete attendance records
        await withCompanyScope(
            supabaseClient.from('attendance').delete().eq('user_id', id),
            companyId
        );
        
        // Delete profile
        const { error } = await withCompanyScope(
            supabaseClient.from('profiles').delete().eq('id', id),
            companyId
        );
        if (error) throw error;
        
        alert('User deleted successfully');
        fetchProfiles();
    } catch (err) {
        alert('Delete failed: ' + err.message);
    }
}


// ═══════════════════════════════════════════════════════════════════════════
// SECTION 4: ATTENDANCE - WEBCAM PHOTO CAPTURE & GPS
// ═══════════════════════════════════════════════════════════════════════════

async function getLocationName(lat, lng) {
    try {
        const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`);
        const data = await response.json();
        return data.display_name || `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    } catch (err) {
        console.error('Geocoding error:', err);
        return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    }
}

async function openAttendanceModal(actionType) {
    currentAction = actionType;
    showModal('faceModal');
    
    const video = document.getElementById("webcam");
    const statusEl = document.getElementById('aiStatus');
    const submitBtn = document.getElementById('finalSubmitBtn');
    const gpsEl = document.getElementById('gpsStatus');
    
    submitBtn.disabled = true;
    userCoords = { lat: null, lng: null, address: null };

    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        video.srcObject = stream;
        webcamRunning = true;
        statusEl.innerText = "📷 Camera Ready";
        statusEl.style.color = "#27ae60";
    } catch (err) {
        alert("Camera access required!");
        return;
    }

    if (!navigator.geolocation) {
        gpsEl.innerText = "⚠️ GPS not supported by this browser";
        return;
    }

    gpsEl.innerText = "📍 Acquiring precise location...";

    // Use watchPosition for live tracking with maximum accuracy
    window._gpsWatchId = navigator.geolocation.watchPosition(
        async (pos) => {
            const { latitude, longitude, accuracy } = pos.coords;
            userCoords.lat = latitude;
            userCoords.lng = longitude;

            gpsEl.innerHTML = `📍 <strong>${latitude.toFixed(6)}, ${longitude.toFixed(6)}</strong> &nbsp;±${Math.round(accuracy)}m &nbsp;<span style="color:#aaa;font-size:11px;">Fetching address...</span>`;

            // Enable submit as soon as we have coords
            submitBtn.disabled = false;

            // Reverse geocode for address name
            try {
                const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1`);
                const data = await res.json();
                const address = data.display_name || `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
                userCoords.address = address;
                gpsEl.innerHTML = `📍 <strong>${latitude.toFixed(6)}, ${longitude.toFixed(6)}</strong> &nbsp;±${Math.round(accuracy)}m<br><span style="font-size:12px;color:#555;">${address}</span>`;
            } catch {
                userCoords.address = `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
            }
        },
        (err) => {
            gpsEl.innerText = `⚠️ GPS Error: ${err.message}`;
            console.error("GPS Error:", err);
        },
        {
            enableHighAccuracy: true,
            maximumAge: 0,
            timeout: 15000
        }
    );
}

async function captureSnapshot() {
    const video = document.getElementById("webcam");
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    
    return new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.8);
    });
}

function closeFaceModal() {
    const video = document.getElementById("webcam");
    if (video && video.srcObject) {
        video.srcObject.getTracks().forEach(track => track.stop());
    }
    if (window._gpsWatchId !== undefined) {
        navigator.geolocation.clearWatch(window._gpsWatchId);
        window._gpsWatchId = undefined;
    }
    webcamRunning = false;
    userCoords = { lat: null, lng: null, address: null };
    closeModal('faceModal');
}

async function handleFinalAttendance() {
    const btn = document.getElementById('finalSubmitBtn');
    btn.disabled = true;
    btn.innerText = "Capturing...";
    
    try {
        const { user, profile } = await getCurrentSessionProfile();
        const companyId = requireCompanyId(profile);
        const now = new Date().toISOString();
        const today = new Date().toISOString().split('T')[0];
        
        console.log('Starting attendance capture:', { currentAction, today, user: user.id });
        
        btn.innerText = "Uploading Photo...";
        const photoBlob = await captureSnapshot();
        const fileName = buildStoragePath(companyId, 'attendance', `${user.id}_${Date.now()}.jpg`);
        const { error: uploadError } = await supabaseClient.storage
            .from('attendance_proof')
            .upload(fileName, photoBlob);
        
        if (uploadError) throw uploadError;
        
        const photoURL = supabaseClient.storage
            .from('attendance_proof')
            .getPublicUrl(fileName).data.publicUrl;
        
        console.log('Photo uploaded:', photoURL);
        btn.innerText = "Saving...";
        
        if (currentAction === 'Check-In') {
            // Check if already checked in today
            const { data: existing } = await withCompanyScope(
                supabaseClient
                    .from('attendance')
                    .select('*')
                    .eq('user_id', user.id)
                    .eq('date', today),
                companyId
            ).maybeSingle();
            
            if (existing) {
                throw new Error('You have already checked in today!');
            }
            
            const insertData = {
                company_id: companyId,
                user_id: user.id,
                date: today,
                status: 'Present',
                mode: 'Photo+GPS',
                check_in: now,
                check_in_photo: photoURL,
                check_in_lat: userCoords.lat,
                check_in_lng: userCoords.lng,
                check_in_address: userCoords.address
            };
            
            console.log('Inserting check-in:', insertData);
            
            const { data, error } = await supabaseClient
                .from('attendance')
                .insert([insertData])
                .select();
            
            if (error) {
                console.error('Insert error:', error);
                throw error;
            }
            
            console.log('Check-in saved successfully:', data);
        } else {
            const { data: existing } = await withCompanyScope(
                supabaseClient
                    .from('attendance')
                    .select('*')
                    .eq('user_id', user.id)
                    .eq('date', today),
                companyId
            ).maybeSingle();
            
            if (!existing) throw new Error('No check-in record found for today');
            
            const checkIn = new Date(existing.check_in);
            const checkOut = new Date();
            const hours = ((checkOut - checkIn) / (1000 * 60 * 60)).toFixed(2);
            
            const { error } = await supabaseClient
                .from('attendance')
                .update({
                    check_out: now,
                    check_out_photo: photoURL,
                    check_out_lat: userCoords.lat,
                    check_out_lng: userCoords.lng,
                    check_out_address: userCoords.address,
                    hours_worked: hours
                })
                .eq('id', existing.id)
                .eq('company_id', companyId);
            
            if (error) throw error;
        }
        
        alert(`${currentAction} recorded successfully!`);
        closeFaceModal();
        location.reload();
    } catch (err) {
        console.error('Attendance error:', err);
        alert("Error: " + err.message);
        btn.disabled = false;
        btn.innerText = "Confirm & Capture Snapshot";
    }
}


// ═══════════════════════════════════════════════════════════════════════════
// SECTION 5: AUTHENTICATION - OTP & LOGIN
// ═══════════════════════════════════════════════════════════════════════════

function setupOtpHandler() {
    const sendOtpBtn = document.getElementById("sendOtpBtn");
    
    sendOtpBtn?.addEventListener("click", async () => {
        const email = document.getElementById("signupEmail").value;
        if (!email) return alert("Please enter an email first!");

        sendOtpBtn.disabled = true;
        sendOtpBtn.innerText = "Sending...";

        try {
            const { error } = await supabaseClient.auth.signInWithOtp({ 
                email,
                options: { 
                    shouldCreateUser: true,
                  
                }
            });

            if (error) throw error;

            alert("OTP sent! Check your email for the 6-digit code.");
            
            let timeLeft = 60;
            const timer = setInterval(() => {
                if (timeLeft <= 0) {
                    clearInterval(timer);
                    sendOtpBtn.disabled = false;
                    sendOtpBtn.innerText = "Send OTP";
                } else {
                    sendOtpBtn.innerText = `Retry (${timeLeft}s)`;
                    timeLeft--;
                }
            }, 1000);

        } catch (err) {
            alert("OTP Error: " + err.message);
            sendOtpBtn.disabled = false;
            sendOtpBtn.innerText = "Send OTP";
        }
    });
}

function setupLoginHandler() {
    const loginForm = document.getElementById('loginForm');
    
    if (!loginForm) {
        console.log("⚠️ Login form not found on this page");
        return;
    }

    const inputs = loginForm.querySelectorAll('input');
    inputs.forEach(input => {
        input.disabled = false;
        input.readOnly = false;
    });

    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        const btn = e.target.querySelector('button[type="submit"]');
        const originalText = btn.innerText;
        
        const email = e.target.email.value;
        const password = e.target.password.value;
        
        btn.disabled = true;
        btn.innerText = "Logging in...";
        
        try {
            const { data: authData, error: authError } = await supabaseClient.auth.signInWithPassword({
                email: email,
                password: password
            });
            
            if (authError) throw authError;
            
            const { data: profile, error: profileError } = await supabaseClient
                .from('profiles')
                .select('role, company_id')
                .eq('id', authData.user.id)
                .single();
            
            if (profileError) throw profileError;
            if (!isSuperAdminRole(profile.role)) {
                requireCompanyId(profile);
            }
            clearSessionProfileCache();
            
            // Determine expected role based on current page
            const currentPage = window.location.pathname;
            let expectedRole = null;
            
            if (currentPage.includes('super-admin')) {
                expectedRole = 'super_admin';
            } else if (currentPage.includes('admin')) {
                expectedRole = 'admin';
            } else if (currentPage.includes('manager')) {
                expectedRole = 'manager';
            } else if (currentPage.includes('employee')) {
                expectedRole = 'employee';
            }
            
            // Validate role matches login page
            if (expectedRole && profile.role !== expectedRole) {
                await supabaseClient.auth.signOut();
                throw new Error(`This login is for ${expectedRole}s only. You are a ${profile.role}.`);
            }
            
            // Redirect based on actual role
            if (profile.role === 'super_admin') {
                window.location.href = '../super-admin/dashboard.html';
            } else if (profile.role === 'admin') {
                window.location.href = '../admin/admin-dashboard.html';
            } else if (profile.role === 'employee') {
                window.location.href = '../employee/employee-dashboard.html';
            } else if (profile.role === 'manager') {
                window.location.href = '../manager/manager-dashboard.html';
            } else {
                throw new Error('Invalid user role');
            }
            
        } catch (err) {
            alert("Login failed: " + err.message);
            btn.disabled = false;
            btn.innerText = originalText;
        }
    });
}


// ═══════════════════════════════════════════════════════════════════════════
// SECTION 6: PROFILE CREATION & EDITING
// ═══════════════════════════════════════════════════════════════════════════

function setupCreateProfileHandler() {
    const createForm = document.getElementById("createProfileForm");
    
    createForm?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button[type="submit"]');
        const originalText = btn.innerText;
        
        const formData = new FormData(createForm);
        const email = formData.get("email");
        const token = formData.get("otp_code");
        const imageFile = document.getElementById('profileImageInput').files[0];

        btn.disabled = true;

        try {
            const { profile: adminProfile } = await getCurrentSessionProfile();
            const companyId = requireCompanyId(adminProfile);
            let photoURL = null;

            // Save admin session before OTP switches it
            const { data: { session: adminSession } } = await supabaseClient.auth.getSession();

            const { data: authUser, error: vError } = await supabaseClient.auth.verifyOtp({
                email, token, type: 'magiclink'
            });
            if (vError) throw vError;

            const password = formData.get("password");
            if (password) {
                const { error: pwError } = await supabaseClient.auth.updateUser({
                    password: password
                });
                if (pwError) throw new Error("Failed to set password: " + pwError.message);
            }

            // Restore admin session so the profile insert runs as admin
            await supabaseClient.auth.setSession({
                access_token: adminSession.access_token,
                refresh_token: adminSession.refresh_token
            });
            clearSessionProfileCache();

            if (imageFile) {
                btn.innerText = "Uploading Photo...";
                const fileName = buildStoragePath(companyId, 'avatars', `${Date.now()}_${email}.jpg`);
                await supabaseClient.storage.from('attendance_proof').upload(fileName, imageFile);
                photoURL = supabaseClient.storage.from('attendance_proof').getPublicUrl(fileName).data.publicUrl;
            }

            btn.innerText = "Saving...";
            const { error: pError } = await supabaseClient.from("profiles").insert([{
                id: authUser.user.id,
                email: email,
                full_name: formData.get("username"),
                role: formData.get("role"),
                profile_photo_url: photoURL,
                department: formData.get("department"),
                shift_start: formData.get("time_in"),
                shift_end: formData.get("time_out"),
                company_id: companyId
            }]);
            
            if (pError) throw pError;
            
            alert("Profile Created!");
            location.reload();

        } catch (err) {
            alert("Error: " + err.message);
            btn.disabled = false;
            btn.innerText = originalText;
        }
    });
}

function setupEditProfileHandler() {
    const editForm = document.getElementById('editProfileForm');
    
    editForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button[type="submit"]');
        const originalText = btn.innerText;
        
        const userId = document.getElementById('editUserId')?.value;
        const newImage = document.getElementById('editProfileImageInput')?.files[0];
        
        let updateData = {
            full_name: document.getElementById('editUsername')?.value,
            role: document.getElementById('editRole')?.value,
            shift_start: document.getElementById('editTimeIn')?.value,
            shift_end: document.getElementById('editTimeOut')?.value
        };
        
        // Only add department if field exists
        const deptField = document.getElementById('editDepartment');
        if (deptField) {
            updateData.department = deptField.value;
        }

        btn.disabled = true;
        btn.innerText = "Updating...";

        try {
            const { profile: sessionProfile } = await getCurrentSessionProfile();
            const companyId = requireCompanyId(sessionProfile);
            if (newImage) {
                btn.innerText = "Uploading Photo...";
                const fileName = buildStoragePath(companyId, 'avatars', `${userId || 'user'}_${Date.now()}.jpg`);
                await supabaseClient.storage.from('attendance_proof').upload(fileName, newImage);
                updateData.profile_photo_url = supabaseClient.storage.from('attendance_proof').getPublicUrl(fileName).data.publicUrl;
            }
            
            const { error: updateError } = await supabaseClient
                .from('profiles')
                .update(updateData)
                .eq('id', userId)
                .eq('company_id', companyId);
            
            if (updateError) throw updateError;
            
            alert("Updated!"); 
            location.reload();
        } catch (err) { 
            alert("Error: " + err.message);
            btn.disabled = false;
            btn.innerText = originalText;
        }
    });
}


// ═══════════════════════════════════════════════════════════════════════════
// SECTION 7: DASHBOARD PROFILE HYDRATION (ALL ROLES)
// ═══════════════════════════════════════════════════════════════════════════

async function validateDashboardAccess() {
    try {
        const { user, profile } = await getCurrentSessionProfile();
        if (!user) {
            window.location.href = '../index.html';
            return false;
        }
        if (!profile) {
            await supabaseClient.auth.signOut();
            window.location.href = '../index.html';
            return false;
        }
        const userRole = profile.role;
        if (!isSuperAdminRole(userRole)) {
            requireCompanyId(profile);
        }
        
        const currentPath = window.location.pathname;
        
        // Check if user role matches dashboard
        if (currentPath.includes('/super-admin/') && userRole !== 'super_admin') {
            alert(`Access Denied: Super admin dashboard requires super_admin role. You are logged in as ${userRole}.`);
            await supabaseClient.auth.signOut();
            window.location.href = '../index.html';
            return false;
        }

        if (currentPath.includes('/admin/') && userRole !== 'admin') {
            alert(`Access Denied: Admin dashboard requires admin role. You are logged in as ${userRole}.`);
            await supabaseClient.auth.signOut();
            window.location.href = '../index.html';
            return false;
        }
        
        if (currentPath.includes('/manager/') && userRole !== 'manager') {
            alert(`Access Denied: Manager dashboard requires manager role. You are logged in as ${userRole}.`);
            await supabaseClient.auth.signOut();
            window.location.href = '../index.html';
            return false;
        }
        
        if (currentPath.includes('/employee/') && userRole !== 'employee') {
            alert(`Access Denied: Employee dashboard requires employee role. You are logged in as ${userRole}.`);
            await supabaseClient.auth.signOut();
            window.location.href = '../index.html';
            return false;
        }
        
        return true;
    } catch (error) {
        console.error('❌ Access validation error:', error);
        window.location.href = '../index.html';
        return false;
    }
}

async function hydrateUserProfile() {
    try {
        const { user, profile } = await getCurrentSessionProfile();
        if (!user) return;
        if (!profile) return;
        
        // Update welcome message (employee dashboard)
        const welcomeEl = document.getElementById('welcomeName');
        if (welcomeEl) {
            const firstName = profile.full_name.split(' ')[0];
            welcomeEl.innerText = `Welcome, ${firstName}!`;
        }
        
        // Update all user-info elements (header)
        document.querySelectorAll('.user-info').forEach(el => {
            el.innerText = profile.full_name;
        });
        
        // Update avatar with first letter of name
        const avatarEl = document.getElementById('userAvatar');
        if (avatarEl) {
            avatarEl.innerText = profile.full_name.charAt(0).toUpperCase();
        }
        
        // Update profile image if exists
        const profileImg = document.getElementById('profileImg');
        if (profileImg && profile.profile_photo_url) {
            profileImg.src = profile.profile_photo_url;
        }
        
        console.log('✅ Profile loaded:', profile.full_name, '-', profile.role);
    } catch (error) {
        console.error('❌ Error loading profile:', error);
    }
}

async function loadProfilePage() {
    try {
        const { user, profile } = await getCurrentSessionProfile();
        if (!user) return;
        if (!profile) return;
        
        // Update header
        document.querySelectorAll('.user-info').forEach(el => el.innerText = profile.full_name);
        const avatarEl = document.getElementById('userAvatar') || document.querySelector('.avatar');
        if (avatarEl) avatarEl.innerText = profile.full_name.charAt(0).toUpperCase();
        
        // Update profile fields
        const fullNameInput = document.getElementById('fullName');
        if (fullNameInput) fullNameInput.value = profile.full_name;
        
        const emailInput = document.getElementById('email');
        if (emailInput) emailInput.value = profile.email || user.email;
        
        const phoneInput = document.getElementById('phone');
        if (phoneInput) phoneInput.value = profile.phone || 'Not set';
        
        const deptInput = document.getElementById('department');
        if (deptInput) deptInput.value = profile.department || 'Not set';
        
        const empIdInput = document.getElementById('empId');
        if (empIdInput) empIdInput.value = user.id.substring(0, 8).toUpperCase();
        
        // Update role badge
        const roleEl = document.getElementById('userRole');
        if (roleEl) {
            roleEl.textContent = profile.role.charAt(0).toUpperCase() + profile.role.slice(1);
            roleEl.className = `role-badge ${profile.role}`;
        }
        
        // Update photo
        const photoPlaceholder = document.getElementById('photoPlaceholder');
        const profilePhoto = document.getElementById('profilePhoto');
        if (profile.profile_photo_url && profilePhoto) {
            profilePhoto.src = profile.profile_photo_url;
            profilePhoto.style.display = 'block';
            if (photoPlaceholder) photoPlaceholder.style.display = 'none';
        } else if (photoPlaceholder) {
            photoPlaceholder.textContent = profile.full_name.charAt(0).toUpperCase();
        }
        
        // Enable edit button ONLY for admin
        const editBtn = document.getElementById('editBtn');
        if (editBtn) {
            if (profile.role === 'admin') {
                editBtn.disabled = false;
            } else {
                editBtn.disabled = true;
                editBtn.title = 'Only admins can edit profiles';
            }
        }
        
        // Load attendance history if on employee profile page
        if (window.loadAttendanceHistory && profile.role === 'employee') {
            setTimeout(() => window.loadAttendanceHistory(), 500);
        }
        
        console.log('✅ Profile page loaded:', profile.full_name);
    } catch (error) {
        console.error('❌ Error loading profile page:', error);
    }
}


// ═══════════════════════════════════════════════════════════════════════════
// SECTION 8: INITIALIZATION
// ═══════════════════════════════════════════════════════════════════════════

document.addEventListener("DOMContentLoaded", async () => {
    console.log("🚀 OfficePulse System Initialized");
    
    setupOtpHandler();
    setupLoginHandler();
    setupCreateProfileHandler();
    setupEditProfileHandler();
    
    if (document.getElementById('profilesTableBody')) {
        fetchProfiles();
    }
    
    // Load user profile for ALL dashboard pages
    const isSuperAdminProtectedPage = window.location.href.includes('/super-admin/dashboard.html') ||
                                      window.location.href.includes('/super-admin/companies.html') ||
                                      window.location.href.includes('/super-admin/company-detail.html');

    const isDashboardPage = window.location.href.includes('-dashboard.html') || 
                           window.location.href.includes('attendance.html') ||
                           window.location.href.includes('team-status.html') ||
                           window.location.href.includes('reports.html') ||
                           window.location.href.includes('leave-requests.html') ||
                           isSuperAdminProtectedPage;
    
    const isProfilePage = window.location.href.includes('profile.html');
    
    // Validate access for dashboard and profile pages
    if (isDashboardPage || isProfilePage) {
        const hasAccess = await validateDashboardAccess();
        if (!hasAccess) return;
    }
    
    if (isDashboardPage) {
        hydrateUserProfile();
    }
    
    if (isProfilePage) {
        loadProfilePage();
    }
});


// ═══════════════════════════════════════════════════════════════════════════
// SECTION 9: LIVE WORKING TABLE
// ═══════════════════════════════════════════════════════════════════════════

async function loadLiveWorking() {
    const container = document.getElementById('liveWorkingTableBody');
    if (!container) return;

    try {
        const { profile: sessionProfile } = await getCurrentSessionProfile();
        const companyId = requireCompanyId(sessionProfile);
        const today = new Date().toISOString().split('T')[0];

        const [{ data: profiles, error: pErr }, { data: attendance, error: aErr }] = await Promise.all([
            withCompanyScope(
                supabaseClient.from('profiles').select('id, full_name, email, role, department, shift_start, shift_end, profile_photo_url'),
                companyId
            ),
            withCompanyScope(
                supabaseClient.from('attendance').select('user_id, check_in, check_out, check_in_address').eq('date', today),
                companyId
            )
        ]);

        if (pErr) throw pErr;
        if (aErr) throw aErr;

        const attendanceMap = new Map((attendance || []).map(a => [a.user_id, a]));
        const allEmployees = (profiles || []).filter(p => p.role !== 'super_admin');

        const onlineCount = allEmployees.filter(p => {
            const a = attendanceMap.get(p.id);
            return a && a.check_in && !a.check_out;
        }).length;

        const countEl = document.getElementById('liveWorkingCount');
        if (countEl) countEl.textContent = allEmployees.length;

        if (!allEmployees.length) {
            container.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:1.5rem;color:#888;">No employees found</td></tr>';
            return;
        }

        container.innerHTML = allEmployees.map(p => {
            const a = attendanceMap.get(p.id);
            let statusLabel, statusClass;
            if (a && a.check_in && !a.check_out) {
                statusLabel = 'Working'; statusClass = 'status-working';
            } else if (a && a.check_in && a.check_out) {
                statusLabel = 'Checked Out'; statusClass = 'status-checkedout';
            } else {
                statusLabel = 'Absent'; statusClass = 'status-absent';
            }
            const avatar = p.profile_photo_url
                ? `<img src="${p.profile_photo_url}" style="width:32px;height:32px;border-radius:50%;object-fit:cover;flex-shrink:0;">`
                : `<div style="width:32px;height:32px;border-radius:50%;background:var(--primary-100,#e0e7ff);display:flex;align-items:center;justify-content:center;font-weight:600;color:var(--primary);font-size:13px;flex-shrink:0;">${p.full_name.charAt(0).toUpperCase()}</div>`;
            return `
                <tr>
                    <td>
                        <div style="display:flex;align-items:center;gap:0.6rem;">
                            ${avatar}
                            <span>${p.full_name}</span>
                        </div>
                    </td>
                    <td><span class="badge ${p.role}">${p.role}</span></td>
                    <td>${p.department || '—'}</td>
                    <td style="display:flex;gap:0.4rem;flex-wrap:wrap;">
                        <a href="mailto:${p.email}?subject=OfficePulse" class="btn-secondary" style="padding:4px 10px;font-size:12px;text-decoration:none;">&#9993; Mail</a>
                        <button class="btn-secondary" style="padding:4px 10px;font-size:12px;" onclick="showEmployeeDetail('${p.id}')">View</button>
                    </td>
                </tr>
            `;
        }).join('');

        // store for modal use
        window._liveEmployees = allEmployees;
        window._liveAttendance = attendanceMap;

    } catch (err) {
        console.error('Live working error:', err);
        container.innerHTML = '<tr><td colspan="4" style="text-align:center;color:red;">Failed to load data</td></tr>';
    }
}

function showEmployeeDetail(id) {
    const p = (window._liveEmployees || []).find(e => e.id === id);
    if (!p) return;
    const a = window._liveAttendance?.get(id);
    const modal = document.getElementById('employeeDetailModal');
    if (!modal) return;

    let statusLabel, statusClass;
    if (a && a.check_in && !a.check_out) { statusLabel = 'Working'; statusClass = 'status-working'; }
    else if (a && a.check_in && a.check_out) { statusLabel = 'Checked Out'; statusClass = 'status-checkedout'; }
    else { statusLabel = 'Absent'; statusClass = 'status-absent'; }

    document.getElementById('empDetailName').textContent = p.full_name;
    document.getElementById('empDetailRole').textContent = p.role;
    document.getElementById('empDetailDept').textContent = p.department || '—';
    document.getElementById('empDetailEmail').textContent = p.email;
    document.getElementById('empDetailShift').textContent = `${p.shift_start || '—'} → ${p.shift_end || '—'}`;
    document.getElementById('empDetailCheckIn').textContent = a?.check_in ? new Date(a.check_in).toLocaleTimeString() : '—';
    document.getElementById('empDetailCheckOut').textContent = a?.check_out ? new Date(a.check_out).toLocaleTimeString() : '—';
    document.getElementById('empDetailLocation').textContent = a?.check_in_address || '—';
    document.getElementById('empDetailStatus').innerHTML = `<span class="emp-status-badge ${statusClass}">${statusLabel}</span>`;
    document.getElementById('empDetailAvatar').textContent = p.full_name.charAt(0).toUpperCase();
    document.getElementById('empDetailMailBtn').setAttribute('href', `mailto:${p.email}?subject=OfficePulse`);
    if (p.profile_photo_url) {
        document.getElementById('empDetailAvatar').style.backgroundImage = `url(${p.profile_photo_url})`;
    }
    modal.style.display = 'flex';
}

window.loadLiveWorking = loadLiveWorking;
window.showEmployeeDetail = showEmployeeDetail;

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 9: EXPOSE FUNCTIONS TO WINDOW
// ═══════════════════════════════════════════════════════════════════════════

window.showSection = showSection;
window.showModal = showModal;
window.closeModal = closeModal;
window.toggleProfileMenu = toggleProfileMenu;
window.editProfile = editProfile;
window.deleteProfile = deleteProfile;
window.openAttendanceModal = openAttendanceModal;
window.closeFaceModal = closeFaceModal;
window.handleFinalAttendance = handleFinalAttendance;
window.loadAttendanceHistory = loadAttendanceHistory;
window.saveProfileData = saveProfileData;
window.getCurrentSessionProfile = getCurrentSessionProfile;
window.withCompanyScope = withCompanyScope;
window.requireCompanyId = requireCompanyId;
window.clearSessionProfileCache = clearSessionProfileCache;

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 10: ATTENDANCE FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

async function loadAttendanceHistory() {
    try {
        const { user, profile } = await getCurrentSessionProfile();
        if (!user) throw new Error('User not authenticated');
        const companyId = requireCompanyId(profile);
        
        const { data: attendance, error } = await withCompanyScope(
            supabaseClient
                .from('attendance')
                .select('*')
                .eq('user_id', user.id)
                .order('date', { ascending: false })
                .limit(10),
            companyId
        );
            
        if (error) throw error;
        
        const tbody = document.getElementById('attendanceTableBody');
        if (!tbody) return;
        
        if (!attendance || attendance.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" class="text-center">No attendance records found</td></tr>';
            return;
        }
        
        tbody.innerHTML = attendance.map(record => `
            <tr>
                <td>${new Date(record.date).toLocaleDateString()}</td>
                <td>${record.check_in ? new Date(record.check_in).toLocaleTimeString() : '-'}</td>
                <td>${record.check_out ? new Date(record.check_out).toLocaleTimeString() : '-'}</td>
                <td>${record.hours_worked || '0'} hrs</td>
                <td><span class="status-badge status-${record.status}">${record.status}</span></td>
                <td>
                    ${record.check_in_photo ? `<button onclick="viewPhoto('${record.check_in_photo}')">In</button>` : ''}
                    ${record.check_out_photo ? `<button onclick="viewPhoto('${record.check_out_photo}')">Out</button>` : ''}
                </td>
            </tr>
        `).join('');
        
    } catch (error) {
        console.error('Error loading attendance:', error);
        const tbody = document.getElementById('attendanceTableBody');
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="6" class="text-center text-danger">Error loading attendance data</td></tr>';
        }
    }
}
