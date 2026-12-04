
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js";
import { getFirestore, collection, getDocs, doc, updateDoc, setDoc, addDoc, deleteDoc, query, where, orderBy, limit, startAfter, Timestamp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyAXNIo4h3Uv7Z8IGdm01zQ8K4WY4G8VLzE",
  authDomain: "uc-intto.firebaseapp.com",
  projectId: "uc-intto",
  storageBucket: "uc-intto.firebasestorage.app",
  messagingSenderId: "156771180433",
  appId: "1:156771180433:web:4f9d57eb6b0e7882ef0430",
  measurementId: "G-ETY9E0F1K6"
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const db = getFirestore(app);
const auth = getAuth(app);

let allBookings = [];
let filteredBookings = [];
let searchableBookings = null;
let isSearchViewActive = false;
let searchDebounceTimer = null;
let duplicateBookingIds = new Set();
const BOOKINGS_PAGE_SIZE = 25;
let currentBookingsPage = 1;
let bookingPageCursors = [null];
let hasNextBookingsPage = false;
let currentBookingId = null;
let closedSchedules = [];
let affectedBookingsForReschedule = [];
let pendingClosureData = null;
let rescheduleCalendarDate = new Date();
let selectedRescheduleDate = null;
let selectedRescheduleTime = null;
let currentRescheduleBookingIndex = null;
let temporaryAssignments = []; 

let singleRescheduleCalendarDate = new Date();
let selectedSingleRescheduleDate = null;
let selectedSingleRescheduleTime = null;
let singleRescheduleAssigned = false;
let downloadDropdownOpen = false;

const timeSlotDisplay = {
  '08:30': '8:30AM - 9:00AM',
  '09:00': '9:00AM - 9:30AM',
  '09:30': '9:30AM - 10:00AM',
  '10:00': '10:00AM - 10:30AM',
  '10:30': '10:30AM - 11:00AM',
  '11:00': '11:00AM - 11:30AM',
  '11:30': '11:30AM - 12:00PM',
  '12:00': '12:00PM - 12:30PM',
  '12:30': '12:30PM - 1:00PM',
  '13:00': '1:00PM - 1:30PM',
  '13:30': '1:30PM - 2:00PM',
  '14:00': '2:00PM - 2:30PM',
  '14:30': '2:30PM - 3:00PM',
  '15:00': '3:00PM - 3:30PM',
  '15:30': '3:30PM - 4:00PM',
  '16:00': '4:00PM - 4:30PM'
};

const timeSlotOrder = Object.keys(timeSlotDisplay);
const timeSlotSortIndex = new Map(timeSlotOrder.map((timeSlot, index) => [timeSlot, index]));
const coworkingServiceType = 'Co-Working Space';

function servicesConflict(firstServiceType, secondServiceType) {
  return firstServiceType !== coworkingServiceType &&
    secondServiceType !== coworkingServiceType;
}

function isSaturdayDate(dateString) {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(year, month - 1, day).getDay() === 6;
}

document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  // Wait for auth state to be restored before making authenticated Firestore reads
  onAuthStateChanged(auth, (user) => {
    if (user) {
      loadBookings();
      loadClosedSchedules();
    }
  });
});

async function loadBookings(page = 1) {
  try {
    if (page === 1) {
      resetBookingsPagination();
      searchableBookings = null;
      isSearchViewActive = false;
    }

    const bookingsRef = collection(db, 'tbiBookings');
    const cursor = bookingPageCursors[page - 1];
    const constraints = [orderBy('date', 'desc'), limit(BOOKINGS_PAGE_SIZE + 1)];
    if (cursor) {
      constraints.push(startAfter(cursor));
    }
    let snapshot = await getDocs(query(bookingsRef, ...constraints));

    const pageDocs = snapshot.docs.slice(0, BOOKINGS_PAGE_SIZE);
    let lastPageDoc = pageDocs[pageDocs.length - 1];
    let pendingDocs = snapshot.docs.slice(BOOKINGS_PAGE_SIZE);
    hasNextBookingsPage = pendingDocs.length > 0;

    if (lastPageDoc) {
      const pageDate = lastPageDoc.data().date;

      while (pendingDocs.length > 0) {
        const nextDateIndex = pendingDocs.findIndex(doc => doc.data().date !== pageDate);
        const sameDateDocs = nextDateIndex === -1
          ? pendingDocs
          : pendingDocs.slice(0, nextDateIndex);
        pageDocs.push(...sameDateDocs);

        if (sameDateDocs.length > 0) {
          lastPageDoc = sameDateDocs[sameDateDocs.length - 1];
        }

        if (nextDateIndex !== -1) {
          hasNextBookingsPage = true;
          break;
        }

        if (snapshot.docs.length < BOOKINGS_PAGE_SIZE + 1) {
          hasNextBookingsPage = false;
          break;
        }

        snapshot = await getDocs(query(
          bookingsRef,
          orderBy('date', 'desc'),
          startAfter(pendingDocs[pendingDocs.length - 1]),
          limit(BOOKINGS_PAGE_SIZE + 1)
        ));
        pendingDocs = snapshot.docs;
        hasNextBookingsPage = pendingDocs.length > 0;
      }

      bookingPageCursors[page] = lastPageDoc;
    }
    currentBookingsPage = page;

    allBookings = [];
    pageDocs.forEach(doc => {
      allBookings.push({
        id: doc.id,
        ...doc.data()
      });
    });

    allBookings.sort(sortBookingsByDateAndTime);

    if (document.getElementById('searchFilter')?.value.trim()) {
      await applyFilters();
      return;
    }

    duplicateBookingIds = new Set();
    try {
      duplicateBookingIds = await findDuplicateBookingIds(allBookings);
    } catch (error) {
      console.error('Error checking duplicate schedules:', error);
      showError('Bookings loaded, but duplicate schedules could not be checked.');
    }

    filteredBookings = [...allBookings];
    renderBookings();
    updateStats();
    updateBookingsPagination();
  } catch (error) {
    console.error('Error loading bookings:', error);
    showError('Failed to load bookings');
  }
}

function updateBookingsPagination() {
  const previousButton = document.getElementById('previousBookingsPage');
  const nextButton = document.getElementById('nextBookingsPage');
  const status = document.getElementById('bookingsPaginationStatus');

  if (!previousButton || !nextButton || !status) return;

  previousButton.disabled = currentBookingsPage === 1;
  nextButton.disabled = !hasNextBookingsPage;
  status.textContent = `Page ${currentBookingsPage}`;
}

function resetBookingsPagination() {
  currentBookingsPage = 1;
  bookingPageCursors = [null];
  hasNextBookingsPage = false;
}

function renderBookings() {
  const tbody = document.getElementById('bookingsTableBody');
  
  if (filteredBookings.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="loading-row">
          <i class="fa-solid fa-inbox"></i> No bookings found
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filteredBookings.map(booking => `
    <tr>
      <td>
        <strong>#${booking.id.substring(0, 8)}</strong>
        ${duplicateBookingIds.has(booking.id) ? '<span class="duplicate-schedule-badge" title="Matches another booking by client name, email, project, team members, and description">Duplicate</span>' : ''}
      </td>
      <td>${booking.serviceType || 'TBI Assessment'}</td>
      <td>${booking.fullName}</td>
      <td>${booking.email}</td>
      <td>${booking.projectName || '-'}</td>
      <td>${formatDate(booking.date)}</td>
      <td>${timeSlotDisplay[booking.timeSlot] || booking.timeSlotDisplay}</td>
      <td><span class="status-badge ${booking.status}">${booking.status}</span></td>
      <td>${formatTimestamp(booking.createdAt)}</td>
      <td>
        <div class="action-buttons">
          <button class="btn-action btn-view" onclick="viewBooking('${booking.id}')">
            <i class="fa-solid fa-eye"></i> View
          </button>
          ${booking.status === 'pending' || booking.status === 'confirmed' || booking.status === 'rescheduled' ? `
            <button class="btn-action btn-reschedule" onclick="openRescheduleModal('${booking.id}')">
              <i class="fa-solid fa-calendar-alt"></i> Reschedule
            </button>
          ` : ''}
          ${booking.status === 'pending' ? `
            <button class="btn-action btn-confirm" onclick="confirmBooking('${booking.id}')">
              <i class="fa-solid fa-check"></i> Confirm
            </button>
          ` : ''}
          ${booking.status === 'confirmed' || booking.status === 'rescheduled' ? `
            <button class="btn-action btn-complete" onclick="completeBooking('${booking.id}')">
              <i class="fa-solid fa-check-double"></i> Complete
            </button>
          ` : ''}
          ${booking.status === 'pending' || booking.status === 'confirmed' || booking.status === 'rescheduled' ? `
            <button class="btn-action btn-cancel" onclick="cancelBooking('${booking.id}')">
              <i class="fa-solid fa-times"></i> Cancel
            </button>
          ` : ''}
        </div>
      </td>
    </tr>
  `).join('');
}

async function findDuplicateBookingIds(bookings) {
  const emails = [...new Set(bookings
    .map(booking => booking.email)
    .filter(email => typeof email === 'string' && email.trim()))];
  const candidateBookings = [];

  for (let i = 0; i < emails.length; i += 30) {
    const snapshot = await getDocs(query(
      collection(db, 'tbiBookings'),
      where('email', 'in', emails.slice(i, i + 30))
    ));
    snapshot.forEach(doc => {
      candidateBookings.push({
        id: doc.id,
        ...doc.data()
      });
    });
  }

  const bookingsByDetails = new Map();
  candidateBookings.forEach(booking => {
    const details = [
      booking.fullName,
      booking.email,
      booking.projectName,
      booking.teamMembers,
      booking.projectDescription
    ].map(value => typeof value === 'string'
      ? value.trim().replace(/\s+/g, ' ').toLowerCase()
      : '');

    if (details.some(value => !value)) return;

    const key = JSON.stringify(details);
    if (!bookingsByDetails.has(key)) {
      bookingsByDetails.set(key, []);
    }
    bookingsByDetails.get(key).push(booking.id);
  });

  return new Set(
    [...bookingsByDetails.values()]
      .filter(bookingIds => bookingIds.length > 1)
      .flat()
  );
}

function updateStats() {
  const stats = {
    pending: 0,
    confirmed: 0,
    completed: 0,
    cancelled: 0
  };
  
  allBookings.forEach(booking => {
    if (stats.hasOwnProperty(booking.status)) {
      stats[booking.status]++;
    }
  });
  
  document.getElementById('pendingCount').textContent = stats.pending;
  document.getElementById('confirmedCount').textContent = stats.confirmed;
  document.getElementById('completedCount').textContent = stats.completed;
  document.getElementById('cancelledCount').textContent = stats.cancelled;
}

function setupEventListeners() {
  document.getElementById('statusFilter')?.addEventListener('change', applyFilters);
  document.getElementById('serviceFilter')?.addEventListener('change', applyFilters);
  document.getElementById('dateFilter')?.addEventListener('change', applyFilters);
  document.getElementById('searchFilter')?.addEventListener('input', () => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(applyFilters, 250);
  });
  document.getElementById('resetFilters')?.addEventListener('click', resetFilters);
  document.getElementById('previousBookingsPage')?.addEventListener('click', () => {
    if (currentBookingsPage > 1) {
      loadBookings(currentBookingsPage - 1);
    }
  });
  document.getElementById('nextBookingsPage')?.addEventListener('click', () => {
    if (hasNextBookingsPage) {
      loadBookings(currentBookingsPage + 1);
    }
  });
  const downloadDropdown = document.getElementById('downloadDropdown');
  const downloadButton = document.getElementById('downloadBookingsBtn');
  const downloadMenu = document.getElementById('downloadDropdownMenu');

  downloadButton?.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleDownloadDropdown();
  });

  downloadMenu?.addEventListener('click', (event) => {
    const option = event.target.closest('.download-option');
    if (!option) return;

    downloadBookingsData(option.dataset.downloadScope);
    closeDownloadDropdown();
  });

  document.addEventListener('click', (event) => {
    if (downloadDropdown && !downloadDropdown.contains(event.target)) {
      closeDownloadDropdown();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeDownloadDropdown();
    }
  });
  
  document.getElementById('closeRescheduleModal')?.addEventListener('click', closeRescheduleModal);
  document.getElementById('cancelReschedule')?.addEventListener('click', closeRescheduleModal);
  document.getElementById('closeViewModal')?.addEventListener('click', closeViewModal);
  
  document.getElementById('openCloseDayModal')?.addEventListener('click', openCloseDayModal);
  document.getElementById('closeCloseDayModal')?.addEventListener('click', closeCloseDayModal);
  document.getElementById('cancelCloseDay')?.addEventListener('click', closeCloseDayModal);
  
  document.getElementById('closeType')?.addEventListener('change', (e) => {
    const timeSlotGroup = document.getElementById('timeSlotGroup');
    if (timeSlotGroup) {
      if (e.target.value === 'specific-hours') {
        timeSlotGroup.style.display = 'block';
      } else {
        timeSlotGroup.style.display = 'none';
      }
    }
  });
  
  document.getElementById('closeDayForm')?.addEventListener('submit', handleCloseDay);
  
  document.getElementById('closeManualRescheduleModal')?.addEventListener('click', closeManualRescheduleModal);
  document.getElementById('cancelManualReschedule')?.addEventListener('click', closeManualRescheduleModal);
  document.getElementById('confirmAllReschedules')?.addEventListener('click', confirmAllReschedules);
  
  document.getElementById('prevMonthReschedule')?.addEventListener('click', () => {
    rescheduleCalendarDate.setMonth(rescheduleCalendarDate.getMonth() - 1);
    renderRescheduleCalendar();
  });
  document.getElementById('nextMonthReschedule')?.addEventListener('click', () => {
    rescheduleCalendarDate.setMonth(rescheduleCalendarDate.getMonth() + 1);
    renderRescheduleCalendar();
  });
  
  document.getElementById('prevMonthSingleReschedule')?.addEventListener('click', () => {
    singleRescheduleCalendarDate.setMonth(singleRescheduleCalendarDate.getMonth() - 1);
    renderSingleRescheduleCalendar();
  });
  document.getElementById('nextMonthSingleReschedule')?.addEventListener('click', () => {
    singleRescheduleCalendarDate.setMonth(singleRescheduleCalendarDate.getMonth() + 1);
    renderSingleRescheduleCalendar();
  });
  
  document.getElementById('confirmSingleReschedule')?.addEventListener('click', handleSingleReschedule);
  
  document.getElementById('rescheduleModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'rescheduleModal') closeRescheduleModal();
  });
  document.getElementById('viewModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'viewModal') closeViewModal();
  });
  document.getElementById('closeDayModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'closeDayModal') closeCloseDayModal();
  });
  document.getElementById('manualRescheduleModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'manualRescheduleModal') closeManualRescheduleModal();
  });
  
  const closeDateInput = document.getElementById('closeDateStart');
  if (closeDateInput) {
    closeDateInput.min = new Date().toISOString().split('T')[0];
  }
}

async function applyFilters() {
  const statusFilter = document.getElementById('statusFilter').value;
  const serviceFilter = document.getElementById('serviceFilter').value;
  const dateFilter = document.getElementById('dateFilter').value;
  const searchFilter = document.getElementById('searchFilter').value.trim().toLowerCase();

  if (searchFilter) {
    try {
      if (!searchableBookings) {
        const snapshot = await getDocs(query(
          collection(db, 'tbiBookings'),
          orderBy('date', 'desc')
        ));
        searchableBookings = snapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data()
        }));
        searchableBookings.sort(sortBookingsByDateAndTime);
        try {
          duplicateBookingIds = await findDuplicateBookingIds(searchableBookings);
        } catch (error) {
          console.error('Error checking duplicate schedules:', error);
          showError('Bookings loaded, but duplicate schedules could not be checked.');
        }
      }

      if (searchFilter !== document.getElementById('searchFilter').value.trim().toLowerCase()) {
        return;
      }

      allBookings = searchableBookings;
      isSearchViewActive = true;
    } catch (error) {
      console.error('Error searching bookings:', error);
      showError('Failed to search bookings');
      return;
    }
  } else if (isSearchViewActive) {
    searchableBookings = null;
    isSearchViewActive = false;
    await loadBookings(1);
    if (statusFilter !== 'all' || serviceFilter !== 'all' || dateFilter) {
      await applyFilters();
    }
    return;
  }
  
  filteredBookings = allBookings.filter(booking => {
    if (statusFilter !== 'all' && booking.status !== statusFilter) return false;
    
    if (serviceFilter !== 'all' && booking.serviceType !== serviceFilter) return false;
    
    if (dateFilter && booking.date !== dateFilter) return false;
    
    if (searchFilter) {
      const searchableText = `
        ${booking.fullName}
        ${booking.email}
        ${booking.projectName}
        ${booking.teamMembers}
      `.toLowerCase();
      
      if (!searchableText.includes(searchFilter)) return false;
    }
    
    return true;
  });

  filteredBookings.sort(sortBookingsByDateAndTime);
  
  renderBookings();
  if (searchFilter) {
    updateSearchPagination();
    updateStats();
  } else {
    updateBookingsPagination();
  }
}

function updateSearchPagination() {
  const previousButton = document.getElementById('previousBookingsPage');
  const nextButton = document.getElementById('nextBookingsPage');
  const status = document.getElementById('bookingsPaginationStatus');

  if (!previousButton || !nextButton || !status) return;

  previousButton.disabled = true;
  nextButton.disabled = true;
  status.textContent = `${filteredBookings.length} search result${filteredBookings.length === 1 ? '' : 's'}`;
}

function sortBookingsByDateAndTime(a, b) {
  const dateA = a.date ? a.date : '';
  const dateB = b.date ? b.date : '';
  const dateCompare = dateB.localeCompare(dateA);

  if (dateCompare !== 0) {
    return dateCompare;
  }

  const timeCompare = getTimeSlotSortIndex(a) - getTimeSlotSortIndex(b);
  if (timeCompare !== 0) {
    return timeCompare;
  }

  const aCreated = a.createdAt?.toDate ? a.createdAt.toDate() : new Date(a.createdAt);
  const bCreated = b.createdAt?.toDate ? b.createdAt.toDate() : new Date(b.createdAt);
  return aCreated - bCreated;
}

function getTimeSlotSortIndex(booking) {
  if (booking.timeSlot && timeSlotSortIndex.has(booking.timeSlot)) {
    return timeSlotSortIndex.get(booking.timeSlot);
  }

  if (booking.timeSlotDisplay) {
    const matchingTimeSlot = timeSlotOrder.find((timeSlot) => timeSlotDisplay[timeSlot] === booking.timeSlotDisplay);
    if (matchingTimeSlot) {
      return timeSlotSortIndex.get(matchingTimeSlot);
    }
  }

  return Number.MAX_SAFE_INTEGER;
}

function resetFilters() {
  document.getElementById('statusFilter').value = 'all';
  document.getElementById('serviceFilter').value = 'all';
  document.getElementById('dateFilter').value = '';
  document.getElementById('searchFilter').value = '';
  applyFilters();
}

function toggleDownloadDropdown(forceState) {
  const dropdown = document.getElementById('downloadDropdown');
  const button = document.getElementById('downloadBookingsBtn');
  const nextState = typeof forceState === 'boolean' ? forceState : !downloadDropdownOpen;

  downloadDropdownOpen = nextState;
  dropdown?.classList.toggle('open', nextState);
  button?.setAttribute('aria-expanded', String(nextState));
}

function closeDownloadDropdown() {
  toggleDownloadDropdown(false);
}

function getDownloadSourceData(scope) {
  const currentViewData = filteredBookings.length > 0 ? filteredBookings : allBookings;

  switch (scope) {
    case 'all':
      return allBookings;
    case 'pending':
    case 'confirmed':
    case 'completed':
    case 'cancelled':
    case 'rescheduled':
      return currentViewData.filter((booking) => booking.status === scope);
    case 'current':
    default:
      return currentViewData;
  }
}

function downloadBookingsData(scope = 'current') {
  const sourceData = getDownloadSourceData(scope);

  if (sourceData.length === 0) {
    alert('No booking data available to download for the selected option.');
    return;
  }

  const headers = [
    'Booking ID',
    'Short ID',
    'Service Type',
    'Client Name',
    'Email',
    'Project Name',
    'Team Members',
    'Project Description',
    'Date (Raw)',
    'Date (Formatted)',
    'Time Slot Code',
    'Time Slot Display',
    'Status',
    'Created At',
    'Updated At',
    'Confirmed At',
    'Completed At',
    'Cancelled At',
    'Rescheduled At',
    'Reschedule Reason',
    'Cancellation Reason',
    'Old Date',
    'Old Time Slot'
  ];

  const rows = sourceData.map((booking) => {
    const timeDisplay = timeSlotDisplay[booking.timeSlot] || booking.timeSlotDisplay || '-';

    return [
      booking.id || '-',
      booking.id ? `#${booking.id.substring(0, 8)}` : '-',
      booking.serviceType || 'TBI Assessment',
      booking.fullName || '-',
      booking.email || '-',
      booking.projectName || '-',
      booking.teamMembers || '-',
      booking.projectDescription || '-',
      booking.date || '-',
      booking.date ? formatDate(booking.date) : '-',
      booking.timeSlot || '-',
      timeDisplay,
      booking.status || '-',
      formatTimestampValue(booking.createdAt),
      formatTimestampValue(booking.updatedAt),
      formatTimestampValue(booking.confirmedAt),
      formatTimestampValue(booking.completedAt),
      formatTimestampValue(booking.cancelledAt),
      formatTimestampValue(booking.rescheduledAt),
      booking.rescheduleReason || '-',
      booking.cancellationReason || '-',
      booking.oldDate || '-',
      booking.oldTimeSlot || '-'
    ];
  });

  const csvContent = [headers, ...rows]
    .map((row) => row.map((cell) => escapeCsvCell(cell)).join(','))
    .join('\n');

  const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const today = new Date().toISOString().split('T')[0];
  const scopeLabel = {
    current: 'current-view',
    all: 'all-bookings',
    pending: 'pending',
    confirmed: 'confirmed',
    completed: 'completed',
    cancelled: 'cancelled',
    rescheduled: 'rescheduled'
  }[scope] || 'current-view';

  link.href = url;
  link.download = `tbi-bookings-${scopeLabel}-${today}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

window.downloadBookingsData = downloadBookingsData;

function escapeCsvCell(value) {
  const normalizedValue = String(value ?? '').replace(/\r?\n|\r/g, ' ').trim();
  const escaped = normalizedValue.replace(/"/g, '""');
  return `"${escaped}"`;
}

function formatTimestampValue(timestamp) {
  if (!timestamp) return '-';

  const parsedDate = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  if (Number.isNaN(parsedDate.getTime())) return '-';

  return parsedDate.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

window.viewBooking = function(bookingId) {
  const booking = allBookings.find(b => b.id === bookingId);
  if (!booking) return;
  
  document.getElementById('viewBookingId').textContent = '#' + booking.id.substring(0, 8);
  document.getElementById('viewServiceType').textContent = booking.serviceType || 'TBI Assessment';
  document.getElementById('viewClientName').textContent = booking.fullName;
  document.getElementById('viewEmail').textContent = booking.email;
  document.getElementById('viewProjectName').textContent = booking.projectName || '-';
  document.getElementById('viewTeamMembers').textContent = booking.teamMembers || '-';
  document.getElementById('viewProjectDescription').textContent = booking.projectDescription || '-';
  document.getElementById('viewDate').textContent = formatDate(booking.date);
  document.getElementById('viewTime').textContent = timeSlotDisplay[booking.timeSlot] || booking.timeSlotDisplay;
  
  const statusBadge = document.getElementById('viewStatus');
  statusBadge.textContent = booking.status;
  statusBadge.className = 'status-badge ' + booking.status;
  
  document.getElementById('viewCreatedAt').textContent = formatTimestamp(booking.createdAt);
  
  document.getElementById('viewModal').classList.add('active');
  document.body.style.overflow = 'hidden';
};

window.openRescheduleModal = function(bookingId) {
  currentBookingId = bookingId;
  const booking = allBookings.find(b => b.id === bookingId);
  if (!booking) return;
  
  document.getElementById('rescheduleClientName').textContent = booking.fullName;
  document.getElementById('rescheduleServiceType').textContent = booking.serviceType || 'TBI Assessment';
  document.getElementById('rescheduleCurrentDate').textContent = formatDate(booking.date);
  document.getElementById('rescheduleCurrentTime').textContent = timeSlotDisplay[booking.timeSlot] || booking.timeSlotDisplay;
  
  singleRescheduleCalendarDate = new Date();
  selectedSingleRescheduleDate = null;
  selectedSingleRescheduleTime = null;
  singleRescheduleAssigned = false;
  
  document.getElementById('assignedScheduleSingle').style.display = 'none';
  document.getElementById('assignBtnSingle').style.display = 'block';
  document.getElementById('timeSlotsReschedule').style.display = 'none';
  document.getElementById('rescheduleReason').value = '';
  
  renderSingleRescheduleCalendar();
  
  document.getElementById('rescheduleModal').classList.add('active');
  document.body.style.overflow = 'hidden';
};

function closeRescheduleModal() {
  document.getElementById('rescheduleModal').classList.remove('active');
  document.body.style.overflow = 'auto';
  currentBookingId = null;
  selectedSingleRescheduleDate = null;
  selectedSingleRescheduleTime = null;
  singleRescheduleAssigned = false;
}

function closeViewModal() {
  document.getElementById('viewModal').classList.remove('active');
  document.body.style.overflow = 'auto';
}

async function handleSingleReschedule() {
  if (!currentBookingId) return;
  
  if (!singleRescheduleAssigned || !selectedSingleRescheduleDate || !selectedSingleRescheduleTime) {
    alert('Please select a new date and time slot first.');
    return;
  }
  
  const reason = document.getElementById('rescheduleReason').value.trim();
  if (!reason) {
    alert('Please enter a reason for rescheduling.');
    return;
  }

  const booking = allBookings.find(b => b.id === currentBookingId);
  if (!booking) {
    alert('Booking not found. Please refresh and try again.');
    return;
  }
  const newDate = formatDateForComparison(selectedSingleRescheduleDate);
  if (isSaturdayDate(newDate) && booking.serviceType !== coworkingServiceType) {
    alert('Only Co-Working Space bookings can be scheduled on Saturdays.');
    return;
  }
  
  const submitBtn = document.getElementById('confirmSingleReschedule');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Rescheduling...';

  const composeWindow = openEmailComposerPlaceholder('Preparing Reschedule Email');
  
  try {
    const newTimeSlot = selectedSingleRescheduleTime;
    
    const bookingRef = doc(db, 'tbiBookings', currentBookingId);
    await updateDoc(bookingRef, {
      oldDate: booking.date,
      oldTimeSlot: booking.timeSlot,
      date: newDate,
      timeSlot: newTimeSlot,
      timeSlotDisplay: timeSlotDisplay[newTimeSlot],
      status: 'rescheduled',
      rescheduleReason: reason,
      rescheduledAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });
    await setDoc(doc(db, 'reservedSlots', currentBookingId), {
      date: newDate,
      timeSlot: newTimeSlot,
      serviceType: booking.serviceType || 'TBI Assessment',
      status: 'rescheduled'
    }, { merge: true });

    const emailOpened = sendRescheduleEmail(booking, newDate, newTimeSlot, reason, composeWindow);

    if (emailOpened) {
      alert('Booking rescheduled successfully! Gmail compose window opened for email notification.');
    } else {
      alert('Booking rescheduled, but your browser blocked the email window. Please allow popups for this site.');
    }
    closeRescheduleModal();
    loadBookings();
    setTimeout(() => location.reload(), 1500);
    
  } catch (error) {
    console.error('Error rescheduling booking:', error);
    alert('Failed to reschedule booking. Please try again.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Confirm Reschedule & Send Email';
  }
}

function renderSingleRescheduleCalendar() {
  const year = singleRescheduleCalendarDate.getFullYear();
  const month = singleRescheduleCalendarDate.getMonth();
  
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                      'July', 'August', 'September', 'October', 'November', 'December'];
  document.getElementById('singleRescheduleMonthDisplay').textContent = `${monthNames[month]} ${year}`;
  
  const firstDay = new Date(year, month, 1).getDay();
  const adjustedFirstDay = firstDay === 0 ? 6 : firstDay - 1; 
  
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const calendarDays = document.getElementById('singleRescheduleCalendarDays');
  calendarDays.innerHTML = '';
  
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  
  for (let i = 0; i < adjustedFirstDay; i++) {
    const emptyDay = document.createElement('div');
    emptyDay.classList.add('mini-calendar-day', 'empty');
    calendarDays.appendChild(emptyDay);
  }
  
  for (let day = 1; day <= daysInMonth; day++) {
    const dayDate = new Date(year, month, day);
    const dayOfWeek = dayDate.getDay();
    const dateString = formatDateForComparison(dayDate);
    
    const dayElement = document.createElement('div');
    dayElement.classList.add('mini-calendar-day');
    dayElement.textContent = day;
    
    if (dayOfWeek === 0) {
      dayElement.classList.add('disabled');
      dayElement.style.display = 'none';
      calendarDays.appendChild(dayElement);
      continue;
    }
    
    if (dayDate < today) {
      dayElement.classList.add('disabled');
    }
    else if (closedSchedules.some(cs => cs.date === dateString && cs.type === 'full-day')) {
      dayElement.classList.add('closed-day');
    }
    else {
      dayElement.addEventListener('click', () => selectSingleRescheduleDate(dayDate, dayElement));
      
      const hasAvailableSlots = checkDayHasAvailableSlots(dateString);
      if (hasAvailableSlots) {
        dayElement.classList.add('has-slots');
      }
    }
    
    if (selectedSingleRescheduleDate && formatDateForComparison(selectedSingleRescheduleDate) === dateString) {
      dayElement.classList.add('selected-reschedule');
    }
    
    calendarDays.appendChild(dayElement);
  }
}

function selectSingleRescheduleDate(date, element) {
  selectedSingleRescheduleDate = date;
  selectedSingleRescheduleTime = null;
  
  document.querySelectorAll('#singleRescheduleCalendarDays .mini-calendar-day').forEach(day => {
    day.classList.remove('selected-reschedule');
  });
  element.classList.add('selected-reschedule');
  
  showSingleRescheduleTimeSlots(date);
}

function showSingleRescheduleTimeSlots(date) {
  const dateString = formatDateForComparison(date);
  const container = document.getElementById('timeSlotsReschedule');
  const grid = document.getElementById('timeSlotsGridReschedule');
  const dateDisplay = document.getElementById('selectedDateReschedule');
  const selectedBooking = currentRescheduleBookingIndex !== null
    ? affectedBookingsForReschedule[currentRescheduleBookingIndex]
    : allBookings.find(b => b.id === currentBookingId);
  const selectedServiceType = selectedBooking?.serviceType;
  const excludedBookingId = currentRescheduleBookingIndex !== null
    ? selectedBooking?.id
    : currentBookingId;
  const isSaturdayClosed = isSaturdayDate(dateString) && selectedServiceType !== coworkingServiceType;
  
  dateDisplay.textContent = `${formatDate(dateString)}${isSaturdayDate(dateString) ? ' - Co-Working Space only' : ''}`;
  
  const timeSlots = ['08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', 
                      '12:00', '12:30', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', 
                      '16:00'];
  
  grid.innerHTML = timeSlots.map(slot => {
    const isClosed = closedSchedules.some(cs => {
      if (cs.date !== dateString) return false;
      if (cs.type === 'full-day') return true;
      if (cs.type === 'specific-hours' && cs.timeSlots?.includes(slot)) return true;
      return false;
    });
    
    if (isClosed) {
      return `<div class="time-slot-reschedule closed">${timeSlotDisplay[slot]}<br><small>Closed</small></div>`;
    }
    if (isSaturdayClosed) {
      return `<div class="time-slot-reschedule closed">${timeSlotDisplay[slot]}<br><small>Co-Working only</small></div>`;
    }

    const isBooked = allBookings.some(b =>
      b.date === dateString && 
      b.timeSlot === slot && 
      b.id !== excludedBookingId &&
      ['pending', 'confirmed', 'rescheduled'].includes(b.status) &&
      servicesConflict(selectedServiceType, b.serviceType)
    ) || temporaryAssignments.some(assignment => {
      if (assignment.bookingIndex === currentRescheduleBookingIndex ||
          assignment.date !== dateString ||
          assignment.timeSlot !== slot) {
        return false;
      }

      const assignedBooking = affectedBookingsForReschedule[assignment.bookingIndex];
      return servicesConflict(selectedServiceType, assignedBooking?.serviceType);
    });
    
    if (isBooked) {
      return `<div class="time-slot-reschedule booked">${timeSlotDisplay[slot]}<br><small>Booked</small></div>`;
    }
    
    const selectedClass = (selectedSingleRescheduleTime === slot) ? 'selected-time' : '';
    return `<div class="time-slot-reschedule ${selectedClass}" onclick="selectSingleRescheduleTime('${slot}', this)">
      ${timeSlotDisplay[slot]}<br><small>Available</small>
    </div>`;
  }).join('');
  
  container.style.display = 'block';
}

window.selectSingleRescheduleTime = function(timeSlot, element) {
  if (!selectedSingleRescheduleDate) {
    alert('Please select a date first.');
    return;
  }
  
  selectedSingleRescheduleTime = timeSlot;
  
  document.querySelectorAll('.time-slot-reschedule').forEach(slot => {
    slot.classList.remove('selected-time');
  });
  element.classList.add('selected-time');
  
  if (currentRescheduleBookingIndex !== null) {
    assignSelectedSlot();
  }
};

window.startAssigning = function(index) {
  currentRescheduleBookingIndex = index;
  
  document.querySelectorAll('.affected-booking-item').forEach((item, i) => {
    if (i === index) {
      item.style.border = '3px solid #166647';
      item.style.background = '#f0f9f0';
    } else {
      item.style.border = '1px solid #dee2e6';
      item.style.background = '#f8f9fa';
    }
  });
  
  document.querySelector('.reschedule-calendar-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

window.reassignBooking = function(index) {
  startAssigning(index);
};

function assignSelectedSlot() {
  if (currentRescheduleBookingIndex === null || !selectedRescheduleDate || !selectedRescheduleTime) {
    return;
  }
  
  const index = currentRescheduleBookingIndex;
  const dateString = formatDateForComparison(selectedRescheduleDate);
  
  const previousAssignment = temporaryAssignments.findIndex(ta => ta.bookingIndex === index);
  if (previousAssignment !== -1) {
    temporaryAssignments.splice(previousAssignment, 1);
  }
  
  temporaryAssignments.push({
    bookingIndex: index,
    date: dateString,
    timeSlot: selectedRescheduleTime
  });
  
  document.getElementById(`assignedSchedule_${index}`).style.display = 'block';
  document.getElementById(`assignedDate_${index}`).textContent = formatDate(dateString);
  document.getElementById(`assignedTime_${index}`).textContent = timeSlotDisplay[selectedRescheduleTime];
  document.getElementById(`assignBtn_${index}`).style.display = 'none';
  
  affectedBookingsForReschedule[index].newDate = dateString;
  affectedBookingsForReschedule[index].newTime = selectedRescheduleTime;
  
  document.querySelectorAll('.affected-booking-item').forEach(item => {
    item.style.border = '1px solid #dee2e6';
    item.style.background = '#f8f9fa';
  });
  
  currentRescheduleBookingIndex = null;
  selectedRescheduleDate = null;
  selectedRescheduleTime = null;
  
  document.getElementById('timeSlotsReschedule').style.display = 'none';
  
  renderRescheduleCalendar();
  
  const nextUnassigned = affectedBookingsForReschedule.findIndex((b, i) => i > index && !b.newDate);
  if (nextUnassigned !== -1) {
    startAssigning(nextUnassigned);
  } else {
    document.querySelector('.reschedule-bookings-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function formatDateForComparison(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function closeManualRescheduleModal() {
  const modal = document.getElementById('manualRescheduleModal');
  modal.classList.remove('active');
  document.body.style.overflow = 'auto';
  
  affectedBookingsForReschedule = [];
  pendingClosureData = null;
  selectedRescheduleDate = null;
  selectedRescheduleTime = null;
  currentRescheduleBookingIndex = null;
  temporaryAssignments = []; 
  
  const form = document.getElementById('closeDayForm');
  if(form) form.reset();
  const timeSlotGroup = document.getElementById('timeSlotGroup');
  if (timeSlotGroup) timeSlotGroup.style.display = 'none';
}

function openEmailComposerPlaceholder(title) {
  const composeWindow = window.open('', '_blank');
  if (!composeWindow) return null;

  try {
    composeWindow.document.write(`
      <html>
        <head><title>${title}</title></head>
        <body style="font-family: Arial, sans-serif; padding: 16px;">
          <p>Preparing email draft...</p>
        </body>
      </html>
    `);
    composeWindow.document.close();
  } catch (error) {
    console.warn('Could not write placeholder content to compose window:', error);
  }

  return composeWindow;
}

function openGmailComposeInWindow(gmailUrl, composeWindow) {
  try {
    if (composeWindow && !composeWindow.closed) {
      composeWindow.location.href = gmailUrl;
      return true;
    }
  } catch (error) {
    console.warn('Could not reuse compose window, trying fallback open:', error);
  }

  const fallbackWindow = window.open(gmailUrl, '_blank');
  return Boolean(fallbackWindow);
}

async function confirmAllReschedules() {
  const btn = document.getElementById('confirmAllReschedules');
  btn.disabled = true;
  btn.textContent = 'Processing...';
  
  try {
    for (let i = 0; i < affectedBookingsForReschedule.length; i++) {
      const booking = affectedBookingsForReschedule[i];
      if (!booking.newDate || !booking.newTime) {
        alert(`Please assign a new schedule for ${booking.fullName} before confirming.`);
        btn.disabled = false;
        btn.textContent = 'Save All Reschedules & Send Emails';
        
        const bookingElement = document.querySelector(`[data-index="${i}"]`);
        bookingElement?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }

      if (isSaturdayDate(booking.newDate) && booking.serviceType !== coworkingServiceType) {
        alert('Only Co-Working Space bookings can be scheduled on Saturdays.');
        btn.disabled = false;
        btn.textContent = 'Save All Reschedules & Send Emails';
        document.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }

    const composeWindows = affectedBookingsForReschedule.map(() => openEmailComposerPlaceholder('Preparing Reschedule Email'));
    let blockedEmails = composeWindows.filter(win => !win).length;
    
    await saveScheduleClosure(
      pendingClosureData.type,
      pendingClosureData.date,
      pendingClosureData.timeSlots,
      pendingClosureData.reason
    );
    
    for (let i = 0; i < affectedBookingsForReschedule.length; i++) {
      const booking = affectedBookingsForReschedule[i];
      const bookingRef = doc(db, 'tbiBookings', booking.id);
      await updateDoc(bookingRef, {
        oldDate: booking.date,
        oldTimeSlot: booking.timeSlot,
        date: booking.newDate,
        timeSlot: booking.newTime,
        timeSlotDisplay: timeSlotDisplay[booking.newTime],
        status: 'rescheduled',
        rescheduleReason: `Admin closed schedule: ${pendingClosureData.reason}`,
        rescheduledAt: Timestamp.now(),
        updatedAt: Timestamp.now()
      });
      await setDoc(doc(db, 'reservedSlots', booking.id), {
        date: booking.newDate,
        timeSlot: booking.newTime,
        serviceType: booking.serviceType || 'TBI Assessment',
        status: 'rescheduled'
      }, { merge: true });

      const opened = sendRescheduleEmail(
        booking,
        booking.newDate,
        booking.newTime,
        `Admin closed schedule: ${pendingClosureData.reason}`,
        composeWindows[i]
      );
      if (!opened) blockedEmails++;
    }
    
    if (blockedEmails > 0) {
      alert(`Schedule closed and ${affectedBookingsForReschedule.length} booking(s) rescheduled successfully, but ${blockedEmails} email window(s) were blocked. Please allow popups for this site.`);
    } else {
      alert(`Schedule closed and ${affectedBookingsForReschedule.length} booking(s) rescheduled successfully! Gmail compose windows opened for email notifications.`);
    }
    
    closeManualRescheduleModal();
    loadClosedSchedules();
    loadBookings();
    
    setTimeout(() => location.reload(), 2000);
    
  } catch (error) {
    console.error('Error confirming reschedules:', error);
    alert('Failed to process reschedules. Please try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save All Reschedules & Send Emails';
  }
}

window.removeClosure = async function(closureId) {
  if (!confirm('Are you sure you want to remove this closure? The time slots will become available again.')) {
    return;
  }
  
  try {
    await deleteDoc(doc(db, 'closedSchedules', closureId));
    alert('Closure removed successfully!');
    loadClosedSchedules();
  } catch (error) {
    console.error('Error removing closure:', error);
    alert('Failed to remove closure.');
  }
};

window.confirmBooking = async function(bookingId) {
  if (!confirm('Confirm this booking?')) return;
  
  try {
    const booking = allBookings.find(b => b.id === bookingId);
    if (!booking) {
      alert('Booking not found. Please refresh and try again.');
      return;
    }

    const composeWindow = openEmailComposerPlaceholder('Preparing Confirmation Email');
    
    const bookingRef = doc(db, 'tbiBookings', bookingId);
    await updateDoc(bookingRef, {
      status: 'confirmed',
      confirmedAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });
    await setDoc(doc(db, 'reservedSlots', bookingId), {
      status: 'confirmed',
      serviceType: booking.serviceType || 'TBI Assessment'
    }, { merge: true });

    const emailOpened = sendApprovalEmail(booking, composeWindow);

    if (emailOpened) {
      alert('Booking confirmed successfully! Gmail compose window opened for confirmation email.');
    } else {
      alert('Booking confirmed, but your browser blocked the email window. Please allow popups for this site.');
    }
    await loadBookings();
  } catch (error) {
    console.error('Error confirming booking:', error);
    alert('Failed to confirm booking.');
  }
};

function getWhatToBring(serviceType) {
  if (serviceType === 'TBI Assessment 1') {
    return `WHAT TO BRING:
• Own Device
• Presentation containing (5-10 mins):
  -Design thinking process
  -BMC`;
  }
  if (serviceType === 'TBI Assessment 2') {
    return `WHAT TO BRING:
• Short Presentation
• Hard Copy-One Pager/Tech Brief (at least 3 copies)`;
  }
  return `WHAT TO BRING:
• Short Presentation
• Hard Copy-One Pager/Tech Brief (at least 3 copies)`;
}

function sendApprovalEmail(booking, composeWindow = null) {
  const recipientEmail = booking.email;
  const clientName = booking.fullName || 'Client';
  const serviceName = booking.serviceType || 'TBI Assessment';
  const projectName = booking.projectName || 'your project';
  
  const subject = encodeURIComponent(`Booking Confirmed: ${serviceName} at UC InTTO`);
  const body = encodeURIComponent(
`Dear ${clientName},

Great news! Your booking at UC InTTO has been CONFIRMED.

BOOKING DETAILS:
• Service: ${serviceName}
• Date: ${formatDate(booking.date)}
• Time: ${timeSlotDisplay[booking.timeSlot]}
• Project: ${projectName}
• Booking ID: #${booking.id.substring(0, 8)}

${getWhatToBring(serviceName)}

WHAT TO WEAR:
• Business Casual
(Non-Compliance will be subjected to rescheduling and/or cancellation of schedule)

LOCATION:
UC InTTO Office
UC Legarda, Reeds Mercury Drugstore 2gueyo2

IMPORTANT REMINDERS:
• Please arrive 5-10 minutes before your scheduled time
• If you need to reschedule, please inform us at least 24 hours in advance
• Prepare questions and materials relevant to your ${serviceName.toLowerCase()}

We look forward to seeing you and supporting your innovation journey!

If you have any questions, feel free to contact us.

Best regards,
UC InTTO Team
University of the Cordilleras
Innovation & Technology Transfer Office

Contact: intto@uc-bcf.edu.ph`
  );
  
  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${recipientEmail}&su=${subject}&body=${body}`;
  return openGmailComposeInWindow(gmailUrl, composeWindow);
}

function sendRescheduleEmail(booking, newDate, newTimeSlot, reason, composeWindow = null) {
  const recipientEmail = booking.email;
  const clientName = booking.fullName || 'Client';
  const serviceName = booking.serviceType || 'TBI Assessment';
  const projectName = booking.projectName || 'your project';

  const subject = encodeURIComponent(`Booking Rescheduled: ${serviceName} at UC InTTO`);
  const body = encodeURIComponent(
`Dear ${clientName},

Your booking at UC InTTO has been RESCHEDULED.

UPDATED BOOKING DETAILS:
• Service: ${serviceName}
• New Date: ${formatDate(newDate)}
• New Time: ${timeSlotDisplay[newTimeSlot]}
• Project: ${projectName}
• Booking ID: #${booking.id.substring(0, 8)}

Reason for reschedule:
${reason}

${getWhatToBring(serviceName)}

Please arrive 5-10 minutes before your scheduled time.

Best regards,
UC InTTO Team
University of the Cordilleras
Innovation & Technology Transfer Office

Contact: intto@uc-bcf.edu.ph`
  );

  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${recipientEmail}&su=${subject}&body=${body}`;
  return openGmailComposeInWindow(gmailUrl, composeWindow);
}

window.completeBooking = async function(bookingId) {
  if (!confirm('Mark this booking as completed?')) return;
  
  try {
    const booking = allBookings.find(b => b.id === bookingId);
    if (!booking) {
      alert('Booking not found. Please refresh and try again.');
      return;
    }

    const bookingRef = doc(db, 'tbiBookings', bookingId);
    await updateDoc(bookingRef, {
      status: 'completed',
      completedAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });
    await setDoc(doc(db, 'reservedSlots', bookingId), {
      status: 'completed',
      serviceType: booking.serviceType || 'TBI Assessment'
    }, { merge: true });

    alert('Booking marked as completed!');
    loadBookings();
    setTimeout(() => location.reload(), 500);
  } catch (error) {
    console.error('Error completing booking:', error);
    alert('Failed to complete booking.');
  }
};

window.cancelBooking = async function(bookingId) {
  const reason = prompt('Enter reason for cancellation:');
  if (!reason) return;
  
  try {
    const booking = allBookings.find(b => b.id === bookingId);
    if (!booking) {
      alert('Booking not found. Please refresh and try again.');
      return;
    }

    const composeWindow = openEmailComposerPlaceholder('Preparing Cancellation Email');
    
    const bookingRef = doc(db, 'tbiBookings', bookingId);
    await updateDoc(bookingRef, {
      status: 'cancelled',
      cancellationReason: reason,
      cancelledAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });
    await setDoc(doc(db, 'reservedSlots', bookingId), {
      status: 'cancelled',
      serviceType: booking.serviceType || 'TBI Assessment'
    }, { merge: true });

    const emailOpened = sendRejectionEmail(booking, reason, composeWindow);

    if (emailOpened) {
      alert('Booking cancelled successfully! Gmail compose window opened for cancellation email.');
    } else {
      alert('Booking cancelled, but your browser blocked the email window. Please allow popups for this site.');
    }
    await loadBookings();
  } catch (error) {
    console.error('Error cancelling booking:', error);
    alert('Failed to cancel booking.');
  }
};

function sendRejectionEmail(booking, reason, composeWindow = null) {
  const recipientEmail = booking.email;
  const clientName = booking.fullName || 'Client';
  const serviceName = booking.serviceType || 'TBI Assessment';
  const projectName = booking.projectName || 'your project';
  
  const subject = encodeURIComponent(`Booking Cancelled: ${serviceName} at UC InTTO`);
  const body = encodeURIComponent(
`Dear ${clientName},

We regret to inform you that your booking at UC InTTO has been CANCELLED.

CANCELLED BOOKING DETAILS:
• Service: ${serviceName}
• Date: ${formatDate(booking.date)}
• Time: ${timeSlotDisplay[booking.timeSlot]}
• Project: ${projectName}
• Booking ID: #${booking.id.substring(0, 8)}

CANCELLATION REASON:
${reason}

NEXT STEPS:
You are welcome to submit a new booking request at your convenience.

To book a new appointment:
1. Visit our booking portal at: https://intto.uc-bcf.edu.ph/tbi-assessment.html
2. Select your preferred date and time slot
3. Fill out the required information
4. Submit your booking request

Alternative options:
• You may contact us directly to discuss alternative arrangements
• Email us at intto@uc-bcf.edu.ph for assistance
• Visit our office during business hours (Monday-Saturday, 8AM-5PM)

We appreciate your understanding and look forward to serving you in the future.

Best regards,
UC InTTO Team
University of the Cordilleras
Innovation & Technology Transfer Office

Contact: intto@uc-bcf.edu.ph
Location: UC Legarda, Reeds Mercury Drugstore 2gueyo2`
  );
  
  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${recipientEmail}&su=${subject}&body=${body}`;
  return openGmailComposeInWindow(gmailUrl, composeWindow);
}

function formatDate(dateString) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateString)
    ? new Date(`${dateString}T00:00:00`)
    : new Date(dateString);
  if (Number.isNaN(date.getTime())) return '-';

  return date.toLocaleDateString('en-US', { 
    year: 'numeric', 
    month: 'long', 
    day: 'numeric' 
  });
}

function formatTimestamp(timestamp) {
  if (!timestamp) return '-';
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  return date.toLocaleDateString('en-US', { 
    year: 'numeric', 
    month: 'short', 
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function showError(message) {
  alert(message);
}

// Calendar View Modal Management
let currentWeekStart = new Date();
currentWeekStart.setDate(currentWeekStart.getDate() - currentWeekStart.getDay() + 1); 

document.getElementById('openCalendarViewModal')?.addEventListener('click', () => {
  openCalendarView();
});

document.getElementById('syncReservedSlotsBtn')?.addEventListener('click', migrateToReservedSlots);

document.getElementById('closeCalendarViewModal')?.addEventListener('click', () => {
  closeCalendarView();
});

document.getElementById('prevWeek')?.addEventListener('click', () => {
  currentWeekStart.setDate(currentWeekStart.getDate() - 7);
  renderCalendarView();
});

document.getElementById('nextWeek')?.addEventListener('click', () => {
  currentWeekStart.setDate(currentWeekStart.getDate() + 7);
  renderCalendarView();
});

function openCalendarView() {
  const modal = document.getElementById('calendarViewModal');
  if (modal) {
    modal.style.display = 'flex';
    renderCalendarView();
  }
}

function closeCalendarView() {
  const modal = document.getElementById('calendarViewModal');
  if (modal) {
    modal.style.display = 'none';
  }
}

async function renderCalendarView() {
  const calendarBody = document.getElementById('calendarViewBody');
  const weekDisplay = document.getElementById('calendarWeekDisplay');
  
  if (!calendarBody || !weekDisplay) return;

  const weekEnd = new Date(currentWeekStart);
  weekEnd.setDate(weekEnd.getDate() + 5); 
  
  const weekStartStr = currentWeekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const weekEndStr = weekEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  weekDisplay.textContent = `Week of ${weekStartStr} - ${weekEndStr}`;
  
  const weekDates = [];
  for (let i = 0; i < 6; i++) {
    const date = new Date(currentWeekStart);
    date.setDate(date.getDate() + i);
    weekDates.push(date);
  }
  
  const timeSlots = ['08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', 
                      '12:00', '12:30', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', 
                      '16:00'];
  
  let html = '';
  timeSlots.forEach(timeSlot => {
    html += `<tr>`;
    html += `<td class="time-slot-cell">${timeSlotDisplay[timeSlot]}</td>`;
    
    weekDates.forEach(date => {
      const dateStr = formatDateForComparison(date);
      const cellData = getCalendarCellData(dateStr, timeSlot);
      html += `<td>${cellData}</td>`;
    });
    
    html += `</tr>`;
  });
  
  calendarBody.innerHTML = html;
}

function getCalendarCellData(dateStr, timeSlot) {
  const closedSlot = closedSchedules.find(cs => {
    const closedDate = cs.date;
    if (closedDate !== dateStr) return false;
    
    if (cs.type === 'full-day') return true;
    if (cs.type === 'specific-hours' && cs.timeSlots?.includes(timeSlot)) return true;
    return false;
  });
  
  if (closedSlot) {
    return `
      <div class="calendar-slot closed">
        <div class="closed-info">
          <i class="fa-solid fa-ban"></i> CLOSED
          <div class="closed-reason">${closedSlot.reason || 'No reason provided'}</div>
        </div>
      </div>
    `;
  }
  
  // PRIORITY LOGIC:
  // 1. Look for ACTIVE bookings first.
  const activeBooking = allBookings.find(b => 
    b.date === dateStr && 
    b.timeSlot === timeSlot &&
    ['pending', 'confirmed', 'rescheduled', 'completed'].includes(b.status)
  );

  // 2. If active booking found, return it.
  if (activeBooking) {
    return `
      <div class="calendar-slot booked" onclick="viewBooking('${activeBooking.id}')">
        <div class="booking-info">
          <div class="booking-name">${activeBooking.fullName}</div>
          <div class="booking-service">${activeBooking.serviceType}</div>
          <span class="booking-status ${activeBooking.status}">${activeBooking.status.toUpperCase()}</span>
        </div>
      </div>
    `;
  } 
  
  // 3. If NO active booking found (even if there is a 'cancelled' one), return empty/available.
  // This means cancelled bookings are effectively invisible on the calendar.
  
  return `
    <div class="calendar-slot available">
      <div style="color: #999; font-size: 12px;">Available</div>
    </div>
  `;
}

document.getElementById('calendarViewModal')?.addEventListener('click', (e) => {
  if (e.target.id === 'calendarViewModal') {
    closeCalendarView();
  }
});

async function loadClosedSchedules() {
  try {
    const closedRef = collection(db, 'closedSchedules');
    const q = query(closedRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    
    closedSchedules = [];
    snapshot.forEach(doc => {
      closedSchedules.push({
        id: doc.id,
        ...doc.data()
      });
    });
    
    renderClosedSchedules();
  } catch (error) {
    console.error('Error loading closed schedules:', error);
  }
}

function renderClosedSchedules() {
  const container = document.getElementById('closedScheduleItems');
  
  if (!container) return; // Guard clause

  if (closedSchedules.length === 0) {
    container.innerHTML = '<p class="loading-text">No closed schedules</p>';
    return;
  }
  
  container.innerHTML = closedSchedules.map(schedule => `
    <div class="closed-schedule-item">
      <div class="schedule-header">
        <span class="schedule-date">${formatDate(schedule.date)}</span>
        <button class="btn-remove-closure" onclick="removeClosure('${schedule.id}')">
          <i class="fa-solid fa-trash"></i> Remove
        </button>
      </div>
      <div class="schedule-time">
        ${schedule.type === 'full-day' ? 'Full Day Closed' : `Time Slots: ${schedule.timeSlots.map(t => timeSlotDisplay[t]).join(', ')}`}
      </div>
      <div class="schedule-reason">
        Reason: ${schedule.reason}
      </div>
    </div>
  `).join('');
}

function openCloseDayModal() {
  const form = document.getElementById('closeDayForm');
  if (form) form.reset();
  
  const timeSlotGroup = document.getElementById('timeSlotGroup');
  if (timeSlotGroup) timeSlotGroup.style.display = 'none';
  
  loadClosedSchedules();
  
  const modal = document.getElementById('closeDayModal');
  if (modal) {
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }
}

function closeCloseDayModal() {
  const modal = document.getElementById('closeDayModal');
  if (modal) {
    modal.classList.remove('active');
    document.body.style.overflow = 'auto';
  }
}

async function handleCloseDay(e) {
  e.preventDefault();
  
  // Use e.target directly to reference the form, avoiding reference errors.
  const form = e.target;
  
  const closeTypeInput = document.getElementById('closeType');
  const closeDateInput = document.getElementById('closeDateStart');
  const closeReasonInput = document.getElementById('closeReason');
  
  if (!closeTypeInput || !closeDateInput || !closeReasonInput) {
    console.error("Missing form elements");
    return;
  }

  const closeType = closeTypeInput.value;
  const closeDate = closeDateInput.value;
  const closeReason = closeReasonInput.value;
  
  let timeSlots = [];
  if (closeType === 'specific-hours') {
    const checkedBoxes = document.querySelectorAll('input[name="closeTimeSlot"]:checked');
    timeSlots = Array.from(checkedBoxes).map(cb => cb.value);
    
    if (timeSlots.length === 0) {
      alert('Please select at least one time slot to close.');
      return;
    }
  }
  
  const submitBtn = form.querySelector('.btn-primary');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Processing...';
  }
  
  try {
    const affectedBookings = allBookings.filter(booking => {
      if (booking.date !== closeDate) return false;
      if (booking.status === 'cancelled' || booking.status === 'completed') return false;
      
      if (closeType === 'full-day') return true;
      
      if (closeType === 'specific-hours' && timeSlots.includes(booking.timeSlot)) return true;
      
      return false;
    });
    
    if (affectedBookings.length > 0) {
      pendingClosureData = {
        type: closeType,
        date: closeDate,
        timeSlots: timeSlots,
        reason: closeReason
      };
      
      affectedBookingsForReschedule = affectedBookings;
      
      closeCloseDayModal();
      
      openManualRescheduleModal();
      
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Confirm Closure';
      }
      return;
    }
    
    await saveScheduleClosure(closeType, closeDate, timeSlots, closeReason);
    
    // Success: Alert first
    alert('Schedule closed successfully!');
    
    // UI Cleanup logic separated into safe blocks
    try {
        if(typeof loadClosedSchedules === 'function') loadClosedSchedules();
        if(form && typeof form.reset === 'function') form.reset();
        const tsGroup = document.getElementById('timeSlotGroup');
        if (tsGroup) tsGroup.style.display = 'none';
    } catch(uiError) {
        console.warn('UI update failed after successful save:', uiError);
        // Do NOT alert failure here, as the save worked.
    }
    
  } catch (error) {
    console.error('Error closing schedule:', error);
    alert('Failed to close schedule. Please try again.');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Confirm Closure';
    }
  }
}

async function saveScheduleClosure(type, date, timeSlots, reason) {
  const closedRef = collection(db, 'closedSchedules');
  await addDoc(closedRef, {
    type: type,
    date: date,
    timeSlots: timeSlots,
    reason: reason,
    createdAt: Timestamp.now()
  });
}

async function migrateToReservedSlots() {
  const btn = document.getElementById('syncReservedSlotsBtn');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-rotate fa-spin"></i> Syncing...';

  try {
    const snapshot = await getDocs(collection(db, 'tbiBookings'));
    let count = 0;
    for (const docSnap of snapshot.docs) {
      const b = docSnap.data();
      if (b.date && b.timeSlot) {
        await setDoc(doc(db, 'reservedSlots', docSnap.id), {
          date: b.date,
          timeSlot: b.timeSlot,
          serviceType: b.serviceType || 'TBI Assessment',
          status: b.status || 'pending'
        });
        count++;
      }
    }
    alert(`Sync complete — ${count} booking(s) are now visible on the public calendar.`);
  } catch (error) {
    console.error('Sync error:', error);
    alert('Sync failed: ' + error.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-rotate"></i> Sync Slots';
  }
}
