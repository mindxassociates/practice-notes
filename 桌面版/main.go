package main

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	goruntime "runtime"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"therapistworkstation/internal/bridge"
	"therapistworkstation/internal/core"
)

// AppVersion is the product version; scripts/check-version.cjs keeps it in
// sync with wails.json and the README.
const AppVersion = "3.45.3"

//go:embed all:web
var webAssets embed.FS

// shimJS gives the (unchanged) frontend the invoke bridge it expects,
// backed by the Go Dispatch method. It is injected into index.html by the
// asset server middleware below, before any page script runs.
const shimJS = `(function(){
  var ready = new Promise(function(resolve){
    (function chk(){
      if (window.go && window.go.bridge && window.go.bridge.Bridge && typeof window.go.bridge.Bridge.Dispatch === "function") resolve();
      else setTimeout(chk, 20);
    })();
  });
  window.__TAURI__ = { core: { invoke: function(cmd, args){
    return ready.then(function(){
      return window.go.bridge.Bridge.Dispatch(cmd, JSON.stringify(args || {}));
    }).then(function(txt){
      if (txt === undefined || txt === null || txt === "") return null;
      return JSON.parse(txt);
    });
  } } };
})();`

func shimMiddleware(assets fs.FS) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/" || r.URL.Path == "/index.html" {
				if data, err := fs.ReadFile(assets, "index.html"); err == nil {
					html := strings.Replace(string(data), "<head>", "<head>\n<script>"+shimJS+"</script>", 1)
					w.Header().Set("Content-Type", "text/html; charset=utf-8")
					_, _ = w.Write([]byte(html))
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

type platform struct {
	mu  sync.Mutex
	ctx context.Context
}

func (p *platform) setCtx(ctx context.Context) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ctx = ctx
}

func (p *platform) OpenPath(dir string) error {
	var cmd *exec.Cmd
	switch goruntime.GOOS {
	case "windows":
		cmd = exec.Command("explorer", dir)
	case "darwin":
		cmd = exec.Command("open", dir)
	default:
		cmd = exec.Command("xdg-open", dir)
	}
	return cmd.Start()
}

func (p *platform) PickFile(title string, pattern string) (string, error) {
	p.mu.Lock()
	ctx := p.ctx
	p.mu.Unlock()
	if ctx == nil {
		return "", errors.New("应用尚未就绪")
	}
	opts := wailsruntime.OpenDialogOptions{Title: title}
	if pattern != "" {
		opts.Filters = []wailsruntime.FileFilter{{DisplayName: title, Pattern: pattern}}
	}
	return wailsruntime.OpenFileDialog(ctx, opts)
}

func (p *platform) RequestQuit() {
	p.mu.Lock()
	ctx := p.ctx
	p.mu.Unlock()
	if ctx != nil {
		wailsruntime.Quit(ctx)
	}
}

func (p *platform) OpenURL(url string) error {
	p.mu.Lock()
	ctx := p.ctx
	p.mu.Unlock()
	if ctx != nil {
		wailsruntime.BrowserOpenURL(ctx, url)
		return nil
	}
	var cmd *exec.Cmd
	switch goruntime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	return cmd.Start()
}

// deepLinkFromArgs returns the first practicenotes:// argument, if any.
// A link carries only a record ID (practicenotes://client/<id>), never data.
func deepLinkFromArgs(args []string) string {
	for _, a := range args {
		if strings.HasPrefix(a, "practicenotes://") {
			return a
		}
	}
	return ""
}

// registerProtocol best-effort registers the practicenotes:// URL scheme
// for the current user on Windows (HKCU, no admin rights needed), pointing
// at this executable. macOS registration lives in the app bundle's
// Info.plist (see build-macos.sh); other platforms are a no-op.
func registerProtocol() {
	if goruntime.GOOS != "windows" {
		return
	}
	exe, err := os.Executable()
	if err != nil || exe == "" {
		return
	}
	base := `HKCU\Software\Classes\practicenotes`
	_ = exec.Command("reg", "add", base, "/ve", "/d", "URL:Practice Notes", "/f").Run()
	_ = exec.Command("reg", "add", base, "/v", "URL Protocol", "/d", "", "/f").Run()
	_ = exec.Command("reg", "add", base+`\shell\open\command`, "/ve", "/d", `"`+exe+`" "%1"`, "/f").Run()
}

func main() {
	if runUpdateHelperIfRequested(os.Args[1:]) {
		return
	}
	cleanupPostUpdate()
	assets, err := fs.Sub(webAssets, "web")
	if err != nil {
		panic(err)
	}
	rt := core.NewRuntime()
	pf := &platform{}
	br := bridge.New(rt, pf)
	br.Version = AppVersion

	if u := deepLinkFromArgs(os.Args[1:]); u != "" {
		bridge.SetPendingDeepLink(u)
	}
	registerProtocol()

	err = wails.Run(&options.App{
		Title:     "Practice Notes",
		Width:     1180,
		Height:    780,
		MinWidth:  900,
		MinHeight: 620,
		BackgroundColour: &options.RGBA{R: 0x4A, G: 0x77, B: 0x8B, A: 0xFF},
		AssetServer: &assetserver.Options{
			Assets:     assets,
			Middleware: shimMiddleware(assets),
		},
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId: "mindx.practicenotes",
			OnSecondInstanceLaunch: func(data options.SecondInstanceData) {
				if u := deepLinkFromArgs(data.Args); u != "" {
					bridge.SetPendingDeepLink(u)
				}
				pf.mu.Lock()
				ctx := pf.ctx
				pf.mu.Unlock()
				if ctx != nil {
					wailsruntime.WindowUnminimise(ctx)
					wailsruntime.Show(ctx)
				}
			},
		},
		OnStartup: func(ctx context.Context) {
			pf.setCtx(ctx)
		},
		Bind: []interface{}{br},
	})
	if err != nil {
		panic(err)
	}
}
