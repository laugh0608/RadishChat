package chat

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Config struct {
	PublicURL, Database, WebDir                          string
	OIDCIssuer, OIDCClientID, OIDCSecret, OIDCClientAuth string
	Registration                                         RegistrationMode
	InviteCode, TrustedProxyIP                           string
	EncryptionDeviceKeys, EncryptionWeb                  bool
	EncryptionTimedMessages                              bool
}

type Server struct {
	db                   *sql.DB
	mux                  *http.ServeMux
	cfg                  Config
	oidc                 *oidcLogin
	secure               bool
	proxyIP              netip.Addr
	inviteHash           []byte
	events               subscribers
	gate                 chan struct{}
	encryptionNow        func() time.Time
	stopRetentionCleanup func()
	rateMu               sync.Mutex
	attempts             map[string]rateEntry
	nextSweep            time.Time
}

func originURL(s string) (*url.URL, bool) {
	u, err := url.Parse(s)
	if err != nil || u.Opaque != "" || u.User != nil || u.Hostname() == "" || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery || u.Path != "" || u.RawPath != "" {
		return nil, false
	}
	return u, safeURL(u)
}

func safeURL(u *url.URL) bool {
	host := u.Hostname()
	ip := net.ParseIP(host)
	return u.Scheme == "https" || (u.Scheme == "http" && (host == "localhost" || (ip != nil && ip.IsLoopback())))
}

func New(cfg Config) (*Server, error) {
	cfg.PublicURL = strings.TrimSuffix(cfg.PublicURL, "/")
	u, ok := originURL(cfg.PublicURL)
	if !ok || cfg.PublicURL != u.Scheme+"://"+u.Host {
		return nil, errors.New("RADISHCHAT_PUBLIC_URL 必须为 HTTPS 源地址，本机回环地址可用 HTTP")
	}
	if cfg.EncryptionDeviceKeys && u.Scheme != "https" {
		return nil, errors.New("加密设备与密钥接口需要 HTTPS 源地址")
	}
	if cfg.EncryptionWeb && (!cfg.EncryptionDeviceKeys || cfg.WebDir == "") {
		return nil, errors.New("加密 Web 候选需要启用加密设备接口并配置 Web 构建目录")
	}
	if cfg.EncryptionTimedMessages && !cfg.EncryptionDeviceKeys {
		return nil, errors.New("限时消息试验需要启用加密设备接口")
	}
	var inviteHash []byte
	switch cfg.Registration {
	case "":
		cfg.Registration = RegistrationOff
	case RegistrationOff, RegistrationOpen:
	case RegistrationInvite:
		if !inviteCodePattern.MatchString(cfg.InviteCode) {
			return nil, errors.New("邀请码模式需要 48 位小写十六进制 RADISHCHAT_INVITE_CODE")
		}
		inviteHash = digest(cfg.InviteCode)
	default:
		return nil, errors.New("RADISHCHAT_REGISTRATION 仅接受 off、on 或 invite")
	}
	cfg.InviteCode = ""
	var proxyIP netip.Addr
	if cfg.TrustedProxyIP != "" {
		var err error
		proxyIP, err = netip.ParseAddr(cfg.TrustedProxyIP)
		if err != nil || proxyIP.Zone() != "" {
			return nil, errors.New("RADISHCHAT_TRUSTED_PROXY_IP 必须为单个 IPv4 或 IPv6 地址")
		}
		proxyIP = proxyIP.Unmap()
	}
	o, err := newOIDC(cfg, u.Scheme == "https")
	if err != nil {
		return nil, err
	}
	db, err := openDB(cfg.Database)
	if err != nil {
		return nil, err
	}
	s := &Server{db: db, mux: http.NewServeMux(), cfg: cfg, oidc: o, secure: u.Scheme == "https", proxyIP: proxyIP,
		inviteHash: inviteHash, gate: make(chan struct{}, 4), attempts: make(map[string]rateEntry), encryptionNow: time.Now}
	s.routes()
	s.stopRetentionCleanup = startRetentionCleanup(db)
	return s, nil
}

func (s *Server) Close() error {
	s.stopRetentionCleanup()
	return s.db.Close()
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := s.db.PingContext(r.Context()); err != nil {
			fail(w, 503, "数据库不可用")
			return
		}
		reply(w, 200, map[string]string{"status": "ok"})
	})
	s.mux.HandleFunc("GET /api/v1/info", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, 200, map[string]any{
			"name": "RadishChat", "apiVersion": 1, "registration": s.cfg.Registration != RegistrationOff,
			"registrationInviteRequired": s.cfg.Registration == RegistrationInvite,
			"radishLogin":                s.oidc != nil, "endToEndEncryption": false,
			"encryptedChatPreview":      s.cfg.EncryptionWeb,
			"timedEncryptedChatPreview": s.cfg.EncryptionWeb && s.cfg.EncryptionTimedMessages,
		})
	})
	s.mux.HandleFunc("POST /api/v1/register", s.register)
	s.mux.HandleFunc("POST /api/v1/login", s.login)
	s.mux.HandleFunc("POST /api/v1/logout", s.logout)
	s.mux.HandleFunc("POST /api/v1/auth/local/recover", s.recoverLocalAccount)
	s.mux.HandleFunc("POST /api/v1/auth/radish/start", s.oidcStart)
	s.mux.HandleFunc("GET /api/v1/auth/radish/callback", s.oidcCallback)
	s.mux.HandleFunc("GET /api/v1/me", s.withUser(func(w http.ResponseWriter, _ *http.Request, u user) { reply(w, 200, u) }))
	s.mux.HandleFunc("GET /api/v1/bots", s.withUser(s.listBots))
	s.mux.HandleFunc("POST /api/v1/bots", s.withUser(s.createBot))
	s.mux.HandleFunc("POST /api/v1/bots/{bot}/credential/rotate", s.withUser(s.rotateBotCredential))
	s.mux.HandleFunc("DELETE /api/v1/bots/{bot}/credential", s.withUser(s.revokeBotCredential))
	s.mux.HandleFunc("GET /api/v1/bots/{bot}/installations", s.withUser(s.listOwnedBotInstallations))
	s.mux.HandleFunc("POST /api/v1/bots/{bot}/installations/{installation}/approve", s.withUser(s.approveBotInstallation))
	s.mux.HandleFunc("DELETE /api/v1/bot-installations/{installation}", s.withUser(s.removeBotInstallation))
	s.mux.HandleFunc("GET /api/v1/bot/me", s.botMe)
	s.mux.HandleFunc("GET /api/v1/bot/rooms/{room}/installation", s.botRoomInstallation)
	s.mux.HandleFunc("GET /api/v1/bot/rooms/{room}/events", s.listBotEvents)
	s.mux.HandleFunc(botReplyRoute, s.replyBotEvent)
	s.mux.HandleFunc("GET /api/v1/events", s.withUser(s.stream))
	s.mux.HandleFunc("GET /api/v1/rooms", s.withUser(s.listRooms))
	s.mux.HandleFunc("POST /api/v1/rooms/direct", s.withUser(s.directRoom))
	s.mux.HandleFunc("POST /api/v1/rooms/group", s.withUser(s.groupRoom))
	s.mux.HandleFunc("GET /api/v1/rooms/{room}/bot-installations", s.withUser(s.listGroupBotInstallations))
	s.mux.HandleFunc("GET /api/v1/rooms/{room}/bots/{bot}/installation", s.withUser(s.groupBotInstallation))
	s.mux.HandleFunc("PUT /api/v1/rooms/{room}/bots/{bot}/installation", s.withUser(s.groupBotInstallation))
	s.mux.HandleFunc("POST /api/v1/rooms/{room}/bot-installations/{installation}/commands", s.withUser(s.invokeBotCommand))
	s.mux.HandleFunc("GET /api/v1/rooms/{room}/members", s.withUser(s.listMembers))
	s.mux.HandleFunc("POST /api/v1/rooms/{room}/members", s.withUser(s.addMember))
	s.mux.HandleFunc("DELETE /api/v1/rooms/{room}/members/{member}", s.withUser(s.removeMember))
	s.mux.HandleFunc("POST /api/v1/rooms/{room}/leave", s.withUser(s.leaveGroup))
	s.mux.HandleFunc("GET /api/v1/rooms/{room}/messages", s.withUser(s.listMessages))
	s.mux.HandleFunc("POST /api/v1/rooms/{room}/messages", s.withUser(s.sendMessage))
	s.mux.HandleFunc("POST /api/v1/rooms/{room}/messages/{message}/reports", s.withUser(s.submitMessageReport))
	if s.cfg.EncryptionDeviceKeys {
		s.encryptionDeviceRoutes()
	}
	s.mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) { fail(w, 404, "接口不存在") })

	if s.cfg.WebDir != "" {
		s.webRoutes()
	}
}

const webPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"

var hashedWebAsset = regexp.MustCompile(`^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(js|css|wasm)$`)

func (s *Server) webRoutes() {
	assetDir := filepath.Join(s.cfg.WebDir, "assets")
	assets := http.StripPrefix("/assets/", http.FileServer(http.Dir(assetDir)))
	s.mux.HandleFunc("GET /assets/", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/assets/")
		if hashedWebAsset.MatchString(name) {
			if info, err := os.Stat(filepath.Join(assetDir, name)); err == nil && info.Mode().IsRegular() {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				if strings.HasSuffix(name, ".wasm") {
					w.Header().Set("Content-Type", "application/wasm")
				}
			}
		}
		assets.ServeHTTP(w, r)
	})
	servePage := func(policy string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Security-Policy", policy)
			w.Header().Set("Cache-Control", "no-cache")
			file, err := os.Open(filepath.Join(s.cfg.WebDir, "index.html"))
			if errors.Is(err, os.ErrNotExist) {
				http.NotFound(w, r)
				return
			}
			if err != nil {
				http.Error(w, "无法打开 Web 入口", http.StatusInternalServerError)
				return
			}
			defer file.Close()
			info, err := file.Stat()
			if err != nil {
				http.Error(w, "无法读取 Web 入口信息", http.StatusInternalServerError)
				return
			}
			if !info.Mode().IsRegular() {
				http.NotFound(w, r)
				return
			}
			// A rollback can replace the entry with older HTML referencing different assets.
			http.ServeContent(w, r, "index.html", time.Time{}, file)
		}
	}
	s.mux.HandleFunc("GET /{$}", servePage(webPolicy))
	if s.cfg.EncryptionWeb {
		policy := strings.Replace(webPolicy, "script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';", 1)
		s.mux.HandleFunc("GET /encrypted", servePage(policy))
	}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")
	if strings.HasPrefix(r.URL.Path, "/api/") {
		w.Header().Set("Cache-Control", "no-store")
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			if r.Header.Get("Origin") != s.cfg.PublicURL {
				// The reply route uses explicit Bearer credentials, never a session cookie.
				if _, pattern := s.mux.Handler(r); pattern != botReplyRoute {
					fail(w, 403, "请求来源不匹配")
					return
				}
			}
		}
	}
	s.mux.ServeHTTP(w, r)
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func fail(w http.ResponseWriter, status int, message string) {
	reply(w, status, map[string]string{"error": message})
}

func internal(w http.ResponseWriter, operation string, err error) {
	slog.Error("处理请求失败", "operation", operation, "type", fmt.Sprintf("%T", err))
	fail(w, 500, "服务器暂时无法完成请求")
}

func readJSON(w http.ResponseWriter, r *http.Request, dest any) bool {
	return readJSONLimit(w, r, dest, 64<<10)
}

func readJSONLimit(w http.ResponseWriter, r *http.Request, dest any, limit int64) bool {
	if ct := strings.TrimSpace(strings.SplitN(r.Header.Get("Content-Type"), ";", 2)[0]); ct != "application/json" {
		fail(w, 415, "请求必须使用 application/json")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil || dec.Decode(new(any)) != io.EOF {
		fail(w, 400, "请求格式无效或过大")
		return false
	}
	return true
}

func intID(s string) int64 {
	id, err := strconv.ParseInt(s, 10, 64)
	if err != nil || id < 1 {
		return 0
	}
	return id
}
