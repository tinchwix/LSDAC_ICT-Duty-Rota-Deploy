/**
 * LSDAC ICT Rota Generator & Smart Rotation Engine
 */
const RotaEngine = {
  getSabbathsForMonth(year, month) {
    const sabbaths = [];
    const date = new Date(year, month, 1);
    while (date.getMonth() === month) {
      if (date.getDay() === 6) { // 6 = Saturday
        sabbaths.push(new Date(date));
      }
      date.setDate(date.getDate() + 1);
    }
    return sabbaths;
  },

  /**
   * Returns all Saturday dates (YYYY-MM-DD) in a given year & quarter (1..4)
   */
  getSabbathsForQuarter(year, quarter) {
    const startMonth = (quarter - 1) * 3;
    const dates = [];
    for (let m = startMonth; m < startMonth + 3; m++) {
      this.getSabbathsForMonth(year, m).forEach(d => {
        dates.push(this.formatDate(d));
      });
    }
    return dates;
  },

  /**
   * Computes quarter metadata (e.g. "Q4 2026 (October – December 2026)") for a date
   */
  getQuarterInfo(dateStr) {
    const d = dateStr ? new Date(dateStr) : new Date();
    const year = d.getFullYear();
    const month = d.getMonth(); // 0..11
    const quarter = Math.floor(month / 3) + 1;
    const ranges = [
      'January – March',
      'April – June',
      'July – September',
      'October – December'
    ];
    return {
      year,
      quarter,
      key: `${year}-Q${quarter}`,
      shortLabel: `Q${quarter} ${year}`,
      fullLabel: `Quarter ${quarter} (${ranges[quarter - 1]} ${year})`
    };
  },

  /**
   * Returns a dynamic period label for an array of rotas
   */
  getQuarterLabelFromRotas(rotas) {
    if (!rotas || rotas.length === 0) {
      return this.getQuarterInfo().fullLabel;
    }
    const sorted = [...rotas].sort((a, b) => new Date(a.date) - new Date(b.date));
    const first = new Date(sorted[0].date);
    const last = new Date(sorted[sorted.length - 1].date);
    const startStr = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const endStr = last.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    if (startStr === endStr) return startStr;
    if (first.getFullYear() === last.getFullYear()) {
      const m1 = first.toLocaleDateString('en-US', { month: 'long' });
      const m2 = last.toLocaleDateString('en-US', { month: 'long' });
      return `${m1} – ${m2} ${first.getFullYear()}`;
    }
    return `${startStr} – ${endStr}`;
  },

  getNextAvailableSabbathDate() {
    const db = StorageService.getData();
    const rotas = db.rotas || [];
    if (rotas.length === 0) {
      const today = new Date();
      const diff = (6 - today.getDay() + 7) % 7;
      const nextSat = new Date();
      nextSat.setDate(today.getDate() + (diff === 0 ? 7 : diff));
      return this.formatDate(nextSat);
    }

    const dates = rotas.map(r => new Date(r.date)).sort((a, b) => b - a);
    const latestDate = new Date(dates[0]);
    latestDate.setDate(latestDate.getDate() + 7);
    return this.formatDate(latestDate);
  },

  formatDate(dateObj) {
    if (typeof dateObj === 'string') dateObj = new Date(dateObj);
    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  },

  formatReadableDate(dateStr) {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
  },

  formatShortDate(dateStr) {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short'
    });
  },

  /**
   * Auto-assigns participants for a single Sabbath date using fair-share workload distribution
   * and prevents consecutive week burnout
   */
  autoAssignForDate(dateStr) {
    const db = StorageService.getData();
    const roles = db.settings.roles;
    const members = db.members.filter(m => m.status === 'Active');

    if (members.length === 0) {
      alert('Please add active ICT team members first!');
      return null;
    }

    // Identify who served on the previous Sabbath
    const targetDate = new Date(dateStr);
    const targetQuarterKey = this.getQuarterInfo(dateStr).key;
    const sortedRotas = [...(db.rotas || [])].sort((a, b) => new Date(a.date) - new Date(b.date));
    const prevRota = sortedRotas.filter(r => new Date(r.date) < targetDate).pop();
    const servedLastWeek = new Set(prevRota ? Object.values(prevRota.assignments || {}).filter(Boolean) : []);

    const dutyHistory = {};
    members.forEach(m => { dutyHistory[m.id] = 0; });

    // Scope workload balancing to the same quarter so multi-year history (2026-2030) stays fair
    (db.rotas || []).forEach(rota => {
      if (this.getQuarterInfo(rota.date).key !== targetQuarterKey) return;
      Object.values(rota.assignments || {}).forEach(memberId => {
        if (dutyHistory[memberId] !== undefined) {
          dutyHistory[memberId]++;
        }
      });
    });

    const assignedThisSabbath = new Set();
    const assignments = {};

    // Helper score: lower score = prioritized higher
    const getMemberScore = (mId) => {
      let score = (dutyHistory[mId] || 0) * 10;
      if (servedLastWeek.has(mId)) {
        score += 25; // Heavily de-prioritize members who served the immediately preceding week
      }
      return score;
    };

    roles.forEach(role => {
      const eligibleMembers = members.filter(m => {
        const hasSkill = m.skills && m.skills.includes(role.id);
        const isNotAssignedToday = !assignedThisSabbath.has(m.id);
        const isAvailable = !m.unavailableDates || !m.unavailableDates.includes(dateStr);
        return hasSkill && isNotAssignedToday && isAvailable;
      });

      if (eligibleMembers.length > 0) {
        eligibleMembers.sort((a, b) => getMemberScore(a.id) - getMemberScore(b.id));
        const chosen = eligibleMembers[0];
        assignments[role.id] = chosen.id;
        assignedThisSabbath.add(chosen.id);
        dutyHistory[chosen.id] = (dutyHistory[chosen.id] || 0) + 1;
      } else {
        const fallback = members.filter(m => !assignedThisSabbath.has(m.id) && (!m.unavailableDates || !m.unavailableDates.includes(dateStr)));
        if (fallback.length > 0) {
          fallback.sort((a, b) => getMemberScore(a.id) - getMemberScore(b.id));
          assignments[role.id] = fallback[0].id;
          assignedThisSabbath.add(fallback[0].id);
          dutyHistory[fallback[0].id] = (dutyHistory[fallback[0].id] || 0) + 1;
        } else {
          assignments[role.id] = null;
        }
      }
    });

    return assignments;
  },

  /**
   * Helper to check conflicts for a proposed member assignment on a given Sabbath
   */
  getMemberAssignmentConflicts(dateStr, targetRoleId, memberId) {
    if (!memberId) return [];
    const db = StorageService.getData();
    const member = db.members.find(m => m.id === memberId);
    if (!member) return [];

    const warnings = [];

    // 1. Unavailability Check
    if (member.unavailableDates && member.unavailableDates.includes(dateStr)) {
      warnings.push(`⚠️ ${member.name} is marked as unavailable/traveling on ${dateStr}!`);
    }

    // 2. Double booking on the same day
    const rota = (db.rotas || []).find(r => r.date === dateStr);
    if (rota && rota.assignments) {
      Object.entries(rota.assignments).forEach(([rId, assignedMId]) => {
        if (assignedMId === memberId && rId !== targetRoleId) {
          const roleObj = db.settings.roles.find(r => r.id === rId);
          warnings.push(`⚠️ ${member.name} is already assigned to "${roleObj ? roleObj.name : rId}" on this date!`);
        }
      });
    }

    // 3. Consecutive weeks burnout check
    const sortedRotas = [...(db.rotas || [])].sort((a, b) => new Date(a.date) - new Date(b.date));
    const targetIdx = sortedRotas.findIndex(r => r.date === dateStr);
    if (targetIdx > 0) {
      const prevRota = sortedRotas[targetIdx - 1];
      const wasAssignedPrev = Object.values(prevRota.assignments || {}).includes(memberId);
      if (wasAssignedPrev) {
        warnings.push(`ℹ️ ${member.name} served on duty on the previous Sabbath (${prevRota.date}).`);
      }
    }

    return warnings;
  },

  /**
   * Creates a new single week Sabbath rota
   */
  addNewSabbath(dateStr, shouldAutoAssign = true, theme = "Sabbath Divine Worship", notes = "") {
    const db = StorageService.getData();
    const existingIndex = db.rotas.findIndex(r => r.date === dateStr);

    let assignments = {};
    if (shouldAutoAssign) {
      assignments = this.autoAssignForDate(dateStr);
    } else {
      db.settings.roles.forEach(r => { assignments[r.id] = null; });
    }

    const rotaEntry = {
      id: 'rota_' + dateStr,
      date: dateStr,
      theme: theme || "Sabbath Divine Worship",
      preacher: "",
      dutyLeadNotes: notes || "Report to the ICT desk by 08:00 AM for booth warmup, wireless mic checks, and stream setup.",
      assignments: assignments,
      checkedIn: [],
      status: "Published",
      lastUpdated: new Date().toISOString()
    };

    if (existingIndex >= 0) {
      db.rotas[existingIndex] = rotaEntry;
    } else {
      db.rotas.push(rotaEntry);
    }

    db.rotas.sort((a, b) => new Date(a.date) - new Date(b.date));
    StorageService.saveAll();
    return rotaEntry;
  },

  /**
   * Bulk-generates Sabbath rotas for an array of YYYY-MM-DD dates (e.g., an entire quarter),
   * skipping dates that already exist and balancing assignments sequentially.
   */
  async generateBulkSabbaths(datesArray, shouldAutoAssign = true, theme = "Sabbath Divine Worship") {
    const db = StorageService.getData();
    if (!db.rotas) db.rotas = [];
    const existingDates = new Set(db.rotas.map(r => r.date));
    let createdCount = 0;
    let firstCreatedDate = null;

    const sortedDates = [...datesArray].sort();
    for (const dateStr of sortedDates) {
      if (existingDates.has(dateStr)) continue;

      let assignments = {};
      if (shouldAutoAssign) {
        assignments = this.autoAssignForDate(dateStr) || {};
      } else {
        (db.settings.roles || []).forEach(r => { assignments[r.id] = null; });
      }

      const rotaEntry = {
        id: 'rota_' + dateStr,
        date: dateStr,
        theme: theme || "Sabbath Divine Worship",
        preacher: "",
        dutyLeadNotes: "Report to the ICT desk by 08:00 AM for booth warmup, wireless mic checks, and stream setup.",
        assignments,
        checkedIn: [],
        status: "Published",
        lastUpdated: new Date().toISOString()
      };

      db.rotas.push(rotaEntry);
      db.rotas.sort((a, b) => new Date(a.date) - new Date(b.date));
      existingDates.add(dateStr);
      if (!firstCreatedDate) firstCreatedDate = dateStr;
      createdCount++;
    }

    if (createdCount > 0) {
      await StorageService.saveAll();
    }
    return { createdCount, firstCreatedDate };
  },

  /**
   * Removes / Deletes a scheduled Sabbath
   */
  async deleteSabbath(dateStr) {
    const db = StorageService.getData();
    const idx = (db.rotas || []).findIndex(r => r.date === dateStr);
    if (idx < 0) return false;

    db.rotas.splice(idx, 1);
    await StorageService.saveAll();
    return true;
  },

  validateRota(rota) {
    const db = StorageService.getData();
    const conflicts = [];
    const memberRoleMap = {};

    Object.entries(rota.assignments || {}).forEach(([roleId, memberId]) => {
      if (!memberId) return;
      
      const member = db.members.find(m => m.id === memberId);
      const role = db.settings.roles.find(r => r.id === roleId);
      
      if (member) {
        if (member.unavailableDates && member.unavailableDates.includes(rota.date)) {
          conflicts.push(`${member.name} is marked unavailable on ${rota.date} (${role ? role.name : roleId})`);
        }
        if (memberRoleMap[memberId]) {
          const firstRole = db.settings.roles.find(r => r.id === memberRoleMap[memberId]);
          conflicts.push(`${member.name} is assigned to multiple duties: ${firstRole?.name} & ${role?.name}`);
        } else {
          memberRoleMap[memberId] = roleId;
        }
      }
    });

    return conflicts;
  }
};
