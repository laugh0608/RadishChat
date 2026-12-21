package chat

import (
	"fmt"
	"net/http"
	"slices"
	"testing"
)

// Each subscription represents an open tab. The handlers enqueue hints before
// returning, so checking the buffered subscriptions needs no timing assumptions.
func installationSyncCheck(t *testing.T, s *Server, users ...int64) func(string, ...int64) {
	t.Helper()
	tabs := make([]chan struct{}, len(users))
	for i, id := range users {
		ch, stop := s.events.subscribe(id)
		t.Cleanup(stop)
		if ch == nil {
			t.Fatal("could not open subscription")
		}
		tabs[i] = ch
	}
	return func(action string, want ...int64) {
		t.Helper()
		for i, ch := range tabs {
			got := false
			select {
			case <-ch:
				got = true
			default:
			}
			if got != slices.Contains(want, users[i]) {
				t.Errorf("%s: user %d, tab %d received sync = %t, want %v as recipients", action, users[i], i, got, want)
			}
		}
	}
}

func TestBotInstallationSync(t *testing.T) {
	instance := newInstance(t, Config{Registration: RegistrationOpen})
	origin := instance.host.URL
	owner, o := addUser(t, origin, "group-owner")
	developer, d := addUser(t, origin, "developer")
	member, m := addUser(t, origin, "member")
	_, outside := addUser(t, origin, "outside")
	bot := createTestBot(t, developer, origin, "External")
	self := createTestBot(t, owner, origin, "Internal")
	group := createTestGroup(t, owner, origin, "Test group", m.Username)
	room := fmt.Sprintf("/rooms/%d", group)
	path := room + "/bots/" + bot.ID + "/installation"
	check := installationSyncCheck(t, instance.s, o.ID, o.ID, d.ID, m.ID, outside.ID)

	call(t, owner, origin, http.MethodGet, path, nil, http.StatusOK)
	check("preview")
	pending := installTestBot(t, owner, origin, path)
	check("request", o.ID, d.ID)
	installTestBot(t, owner, origin, path)
	check("repeated request")
	call(t, member, origin, http.MethodDelete, "/bot-installations/"+pending.InstallationID, nil, http.StatusNotFound)
	check("unauthorized withdrawal")
	call(t, developer, origin, http.MethodDelete, "/bot-installations/"+pending.InstallationID, nil, http.StatusNoContent)
	check("reject", o.ID, d.ID)
	pending = installTestBot(t, owner, origin, path)
	check("request again", o.ID, d.ID)
	call(t, owner, origin, http.MethodDelete, "/bot-installations/"+pending.InstallationID, nil, http.StatusNoContent)
	check("withdraw", o.ID, d.ID)

	pending = installTestBot(t, owner, origin, path)
	check("new request", o.ID, d.ID)
	approve := "/bots/" + bot.ID + "/installations/" + pending.InstallationID + "/approve"
	call(t, owner, origin, http.MethodPost, approve, nil, http.StatusNotFound)
	check("unauthorized approval")
	call(t, developer, origin, http.MethodPost, approve, nil, http.StatusNoContent)
	check("approve", o.ID, d.ID, m.ID)
	call(t, developer, origin, http.MethodPost, approve, nil, http.StatusNoContent)
	check("repeated approval")
	installTestBot(t, owner, origin, path)
	check("repeated active install")
	call(t, developer, origin, http.MethodDelete, "/bot-installations/"+pending.InstallationID, nil, http.StatusNoContent)
	check("revoke", o.ID, d.ID, m.ID)
	call(t, owner, origin, http.MethodDelete, "/bot-installations/"+pending.InstallationID, nil, http.StatusNotFound)
	check("stale removal")

	active := installTestBot(t, owner, origin, room+"/bots/"+self.ID+"/installation")
	check("same owner", o.ID, m.ID)
	call(t, owner, origin, http.MethodDelete, fmt.Sprintf("%s/members/%d", room, m.ID), nil, http.StatusNoContent)
	check("remove member", o.ID, m.ID)
	call(t, owner, origin, http.MethodDelete, "/bot-installations/"+active.InstallationID, nil, http.StatusNoContent)
	check("former member excluded", o.ID)
}

func TestBotInstallationSyncCurrentOwner(t *testing.T) {
	instance := newInstance(t, Config{Registration: RegistrationOpen})
	origin := instance.host.URL
	owner, o := addUser(t, origin, "group-owner")
	developer, d := addUser(t, origin, "developer")
	successor, m := addUser(t, origin, "successor")
	bot := createTestBot(t, developer, origin, "External")
	group := createTestGroup(t, owner, origin, "Test group", m.Username)
	old := installTestBot(t, owner, origin, fmt.Sprintf("/rooms/%d/bots/%s/installation", group, bot.ID))
	if _, err := instance.s.db.Exec("UPDATE rooms SET owner_id=? WHERE id=?", m.ID, group); err != nil {
		t.Fatal(err)
	}
	check := installationSyncCheck(t, instance.s, o.ID, d.ID, m.ID)
	call(t, developer, origin, http.MethodPost, "/bots/"+bot.ID+"/installations/"+old.InstallationID+"/approve", nil, http.StatusNotFound)
	check("stale requester")
	call(t, successor, origin, http.MethodDelete, "/bot-installations/"+old.InstallationID, nil, http.StatusNoContent)
	check("withdraw after transfer", m.ID, d.ID)
}

func TestBotInstallationSyncFailedCommit(t *testing.T) {
	instance := newInstance(t, Config{Registration: RegistrationOpen})
	origin := instance.host.URL
	owner, o := addUser(t, origin, "group-owner")
	bot := createTestBot(t, owner, origin, "Internal")
	group := createTestGroup(t, owner, origin, "Test group")
	// Fail at COMMIT, after both the write and the recipient lookup succeeded.
	if _, err := instance.s.db.Exec(`CREATE TABLE fail_commit (id INTEGER REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED);
		CREATE TRIGGER fail_install AFTER INSERT ON bot_installations
		BEGIN INSERT INTO fail_commit VALUES(-1); END;`); err != nil {
		t.Fatal(err)
	}
	check := installationSyncCheck(t, instance.s, o.ID)
	call(t, owner, origin, http.MethodPut, fmt.Sprintf("/rooms/%d/bots/%s/installation", group, bot.ID),
		map[string][]string{"permissions": {botInstallationRead}}, http.StatusInternalServerError)
	check("commit failure")
}
