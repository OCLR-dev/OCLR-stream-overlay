package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func updateAssetURL(version string) string {
	return updateAssetBase + "v" + version + "/" + updateZIPName(version)
}

type updateTransport map[string]string

func (files updateTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Method != http.MethodGet || req.Header.Get("User-Agent") == "" {
		return nil, errors.New("unexpected request")
	}
	body, ok := files[req.URL.String()]
	if !ok {
		return nil, errors.New("unexpected update URL")
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body)), ContentLength: -1}, nil
}

func TestUpdateVersionOrdering(t *testing.T) {
	for _, tc := range []struct {
		a, b string
		want int
	}{
		{"0.4.10", "0.4.8", 1}, {"0.5.0", "0.10.0", -1},
		{"1.0.0", "0.99.99", 1}, {"0.0.0", "0.0.0", 0},
	} {
		if got, err := compareStableVersions(tc.a, tc.b); err != nil || got != tc.want {
			t.Errorf("compare %s to %s = %d, %v", tc.a, tc.b, got, err)
		}
	}
	for _, version := range []string{"", "v1.2.3", "0.4.08", "1.2", "1.2.3-rc.1", "1.2.+3", "1.2.3/asset", "1.2.18446744073709551616"} {
		if _, err := parseStableVersion(version); err == nil {
			t.Errorf("accepted invalid stable version %q", version)
		}
	}
}

func TestDownloadOfficialUpdateVerifiesDigestAndSize(t *testing.T) {
	const version = "0.4.10"
	const archive = "release contents"
	sum := sha256.Sum256([]byte(archive))
	digest := hex.EncodeToString(sum[:])
	for _, source := range []string{"asset digest", "sidecar"} {
		t.Run(source, func(t *testing.T) {
			name := updateZIPName(version)
			asset := windowsReleaseAsset{Name: name, Size: int64(len(archive))}
			files := updateTransport{updateAssetURL(version): archive}
			release := windowsRelease{Tag: "v" + version}
			if source == "asset digest" {
				asset.Digest = "sha256:" + digest
			} else {
				body := digest + "  " + name + "\n"
				files[updateAssetURL(version)+".sha256"] = body
				release.Assets = append(release.Assets, windowsReleaseAsset{Name: name + ".sha256", Size: int64(len(body))})
			}
			release.Assets = append(release.Assets, asset)
			b, err := json.Marshal(release)
			if err != nil {
				t.Fatal(err)
			}
			files[updateReleaseAPI] = string(b)
			client := &http.Client{Transport: files}
			candidate, err := queryWindowsRelease(t.Context(), client, updateTarget{Channel: "stable", Version: "0.4.8"})
			if err != nil || candidate == nil || candidate.Version != version || candidate.SHA256 != digest {
				t.Fatalf("check = %+v, %v", candidate, err)
			}
			for _, installed := range []string{version, "1.0.0"} {
				if got, err := queryWindowsRelease(t.Context(), client, updateTarget{Channel: "stable", Version: installed}); got != nil || err != nil {
					t.Fatalf("offered update for %s: %+v, %v", installed, got, err)
				}
			}
			var last int64 = -1
			progress := func(received, total int64) {
				if total != candidate.Size || received <= last || received > total {
					t.Fatalf("invalid progress %d/%d after %d", received, total, last)
				}
				last = received
			}
			nameOnDisk, err := fetchWindowsUpdate(t.Context(), client, candidate, t.TempDir(), progress)
			if err != nil {
				t.Fatal(err)
			}
			if last != candidate.Size {
				t.Fatalf("incomplete progress: %d/%d", last, candidate.Size)
			}
			saved, err := os.ReadFile(nameOnDisk)
			if err != nil || string(saved) != archive {
				t.Fatalf("saved = %q, %v", saved, err)
			}
			for _, damaged := range []string{"", archive + "extra", strings.ToUpper(archive)} {
				files[updateAssetURL(version)] = damaged
				dir := t.TempDir()
				last = -1
				if _, err := fetchWindowsUpdate(t.Context(), client, candidate, dir, progress); err == nil {
					t.Errorf("accepted damaged download %q", damaged)
				}
				if last == candidate.Size {
					t.Fatal("reported completion before verification")
				}
				items, err := os.ReadDir(dir)
				if err != nil || len(items) != 0 {
					t.Fatalf("partial files left behind: %v, %v", items, err)
				}
			}
		})
	}
}

func TestDownloadProgressThrottlesChunkReports(t *testing.T) {
	var seen []int64
	w := downloadProgressWriter{total: 6, report: func(received, total int64) {
		seen = append(seen, received)
	}}
	w.Write([]byte("a"))
	w.lastReport = time.Now().Add(time.Hour)
	w.Write([]byte("bc"))
	w.lastReport = time.Now().Add(-time.Hour)
	w.Write([]byte("d"))
	w.lastReport = time.Now().Add(-time.Hour)
	w.Write([]byte("ef"))
	if len(seen) != 2 || seen[0] != 1 || seen[1] != 4 {
		t.Fatalf("progress reports = %v", seen)
	}
}

func TestOfficialUpdateRequiresStableAssetAndValidDigest(t *testing.T) {
	name := updateZIPName("0.5.0")
	digest := strings.Repeat("a", 64)
	base := windowsReleaseAsset{Name: name, Size: 1, Digest: "sha256:" + digest}
	for _, tc := range []struct {
		name    string
		release windowsRelease
		sidecar string
	}{
		{"prerelease", windowsRelease{Tag: "v0.5.0", Prerelease: true, Assets: []windowsReleaseAsset{base}}, ""},
		{"draft", windowsRelease{Tag: "v0.5.0", Draft: true, Assets: []windowsReleaseAsset{base}}, ""},
		{"custom only", windowsRelease{Tag: "v0.5.0", Assets: []windowsReleaseAsset{{Name: "OCLR-Custom-Match-Windows-x64-v0.5.0.zip", Size: 1, Digest: base.Digest}}}, ""},
		{"missing digest", windowsRelease{Tag: "v0.5.0", Assets: []windowsReleaseAsset{{Name: name, Size: 1}}}, ""},
		{"invalid digest", windowsRelease{Tag: "v0.5.0", Assets: []windowsReleaseAsset{{Name: name, Size: 1, Digest: "sha256:invalid"}}}, ""},
		{"incorrect sidecar", windowsRelease{Tag: "v0.5.0", Assets: []windowsReleaseAsset{{Name: name, Size: 1}, {Name: name + ".sha256", Size: 100}}}, digest + "  other.zip"},
		{"excessive size", windowsRelease{Tag: "v0.5.0", Assets: []windowsReleaseAsset{{Name: name, Size: maxUpdateZIPSize + 1, Digest: base.Digest}}}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b, err := json.Marshal(tc.release)
			if err != nil {
				t.Fatal(err)
			}
			files := updateTransport{updateReleaseAPI: string(b), updateAssetURL("0.5.0") + ".sha256": tc.sidecar}
			got, err := queryWindowsRelease(t.Context(), &http.Client{Transport: files}, updateTarget{Channel: "stable", Version: "0.4.8"})
			if got != nil || err == nil {
				t.Fatalf("accepted invalid release: %+v", got)
			}
		})
	}
}

func TestUpdateRedirectsStayOnGitHubReleaseHosts(t *testing.T) {
	request := func(address string) *http.Request {
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, address, nil)
		if err != nil {
			t.Fatal(err)
		}
		return req
	}
	via := []*http.Request{request(updateAssetURL("1.0.0"))}
	for _, address := range []string{"http://release-assets.githubusercontent.com/asset", "https://example.com/asset", "https://release-assets.githubusercontent.com.example.com/asset", "https://user@release-assets.githubusercontent.com/asset"} {
		if err := updateHTTPClient.CheckRedirect(request(address), via); err == nil {
			t.Errorf("accepted %q", address)
		}
	}
	target := request("https://release-assets.githubusercontent.com/asset")
	if err := updateHTTPClient.CheckRedirect(target, via); err != nil {
		t.Fatal(err)
	}
	if err := updateHTTPClient.CheckRedirect(target, []*http.Request{request(updateReleaseAPI)}); err == nil {
		t.Error("accepted redirected release metadata")
	}
}

func TestRollingUpdateUsesOnlyItsOwnChannelAndNewerBuild(t *testing.T) {
	for _, tc := range []struct{ channel, pkg string }{
		{"preview", "OCLR-Windows-x64"}, {"custom-match", "OCLR-Custom-Match-Windows-x64"},
	} {
		t.Run(tc.channel, func(t *testing.T) {
			current := updateTarget{Channel: tc.channel, Package: tc.pkg, Version: "0.6.1", BuildNumber: 232}
			tag := "rolling-" + tc.channel
			name := tc.pkg + "-v0.6.1-build.234.zip"
			address := updateAssetBase + tag + "/" + name
			const contents = "portable update"
			sum := sha256.Sum256([]byte(contents))
			asset := windowsReleaseAsset{Name: name, Size: int64(len(contents)), Digest: "sha256:" + hex.EncodeToString(sum[:])}
			release := windowsRelease{Tag: tag, Prerelease: true, Assets: []windowsReleaseAsset{
				asset, {Name: tc.pkg + "-v0.6.1-build.233.zip"}, {Name: "Other-v9.9.9-build.999.zip"},
				{Name: tc.pkg + "-v0.6.1-build.235.zip.sha256"},
			}}
			files := updateTransport{address: contents}
			client := &http.Client{Transport: files}
			query := func(r windowsRelease) (*officialUpdate, error) {
				raw, err := json.Marshal(r)
				if err != nil {
					t.Fatal(err)
				}
				files[updateReleases+"tags/"+tag] = string(raw)
				return queryWindowsRelease(t.Context(), client, current)
			}
			candidate, err := query(release)
			if err != nil || candidate == nil || candidate.BuildNumber != 234 || candidate.Version != "0.6.1" || candidate.URL != address {
				t.Fatalf("unexpected candidate: %+v, %v", candidate, err)
			}
			if _, err := fetchWindowsUpdate(t.Context(), client, candidate, t.TempDir(), nil); err != nil {
				t.Fatal(err)
			}
			for _, installed := range []int64{234, 235} {
				current.BuildNumber = installed
				if got, err := query(release); got != nil || err != nil {
					t.Fatalf("offered old build: %+v, %v", got, err)
				}
			}
			current.BuildNumber = 232
			for _, invalid := range []windowsRelease{
				{Tag: "rolling-other", Prerelease: true, Assets: release.Assets},
				{Tag: tag, Prerelease: true, Draft: true, Assets: release.Assets},
				{Tag: tag, Assets: release.Assets},
				{Tag: tag, Prerelease: true, Assets: []windowsReleaseAsset{{Name: "Other-v0.6.1-build.999.zip"}}},
				{Tag: tag, Prerelease: true, Assets: []windowsReleaseAsset{{Name: name, Size: 1, Digest: "sha256:bad"}}},
			} {
				if got, err := query(invalid); got != nil || err == nil {
					t.Fatalf("accepted invalid release: %+v", invalid)
				}
			}
		})
	}
}
