package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	updateReleaseAPI = "https://api.github.com/repos/OCLR-dev/OCLR-stream-overlay/releases/latest"
	updateAssetBase  = "https://github.com/OCLR-dev/OCLR-stream-overlay/releases/download/"
	maxUpdateZIPSize = 1024 * 1024 * 1024
)

// Only the native launcher constructs and retains candidates. The WebView
// receives display information and cannot supply a URL or expected checksum.
type officialUpdate struct {
	Version string
	Size    int64
	SHA256  string
}

var updateHTTPClient = &http.Client{
	Timeout: 15 * time.Minute,
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 || len(via) == 0 || via[0].URL.Host != "github.com" ||
			req.URL.Scheme != "https" || req.URL.User != nil {
			return errors.New("更新下载的重定向无效")
		}
		switch req.URL.Host {
		case "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com":
			return nil
		}
		return errors.New("更新下载重定向到了未知来源")
	},
}

type windowsReleaseAsset struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Digest string `json:"digest"`
}

type windowsRelease struct {
	Tag        string                `json:"tag_name"`
	Draft      bool                  `json:"draft"`
	Prerelease bool                  `json:"prerelease"`
	Assets     []windowsReleaseAsset `json:"assets"`
}

func parseStableVersion(value string) ([3]uint64, error) {
	var version [3]uint64
	parts := strings.Split(value, ".")
	invalid := errors.New("无法识别正式版本号")
	if len(parts) != len(version) {
		return version, invalid
	}
	for i, part := range parts {
		if part == "" || (len(part) > 1 && part[0] == '0') || strings.Trim(part, "0123456789") != "" {
			return version, invalid
		}
		n, err := strconv.ParseUint(part, 10, 64)
		if err != nil {
			return version, invalid
		}
		version[i] = n
	}
	return version, nil
}

func compareStableVersions(a, b string) (int, error) {
	one, err := parseStableVersion(a)
	if err != nil {
		return 0, err
	}
	two, err := parseStableVersion(b)
	if err != nil {
		return 0, err
	}
	for i := range one {
		if one[i] < two[i] {
			return -1, nil
		}
		if one[i] > two[i] {
			return 1, nil
		}
	}
	return 0, nil
}

func checkOfficialUpdate(ctx context.Context, currentVersion string) (*officialUpdate, error) {
	return queryWindowsRelease(ctx, updateHTTPClient, currentVersion)
}

func queryWindowsRelease(ctx context.Context, client *http.Client, currentVersion string) (*officialUpdate, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	body, err := readUpdateResource(ctx, client, updateReleaseAPI, 1<<20)
	if err != nil {
		return nil, err
	}
	var release windowsRelease
	if err := json.Unmarshal(body, &release); err != nil {
		return nil, errors.New("GitHub 返回的版本信息无效")
	}
	version, tagged := strings.CutPrefix(release.Tag, "v")
	if !tagged || release.Draft || release.Prerelease {
		return nil, errors.New("GitHub 返回的版本不是正式版")
	}
	cmp, err := compareStableVersions(version, currentVersion)
	if err != nil || cmp <= 0 {
		return nil, err
	}
	filename := updateZIPName(version)
	var zipAsset, checksumAsset *windowsReleaseAsset
	for i := range release.Assets {
		asset := &release.Assets[i]
		switch asset.Name {
		case filename:
			zipAsset = asset
		case filename + ".sha256":
			checksumAsset = asset
		}
	}
	if zipAsset == nil || zipAsset.Size <= 0 || zipAsset.Size > maxUpdateZIPSize {
		return nil, errors.New("此版本缺少可用的 Windows x64 更新包")
	}
	digest := ""
	if zipAsset.Digest != "" {
		var ok bool
		digest, ok = strings.CutPrefix(zipAsset.Digest, "sha256:")
		if !ok {
			return nil, errors.New("更新包的哈希格式无效")
		}
	} else {
		if checksumAsset == nil || checksumAsset.Size <= 0 || checksumAsset.Size > 1024 {
			return nil, errors.New("更新包缺少 SHA-256 校验信息")
		}
		sidecar, err := readUpdateResource(ctx, client, updateAssetURL(version)+".sha256", 1024)
		if err != nil {
			return nil, err
		}
		fields := strings.Fields(string(sidecar))
		if len(fields) != 2 || strings.TrimPrefix(fields[1], "*") != filename {
			return nil, errors.New("SHA-256 校验文件与更新包不匹配")
		}
		digest = fields[0]
	}
	raw, err := hex.DecodeString(digest)
	if err != nil || len(raw) != sha256.Size {
		return nil, errors.New("更新包的 SHA-256 值无效")
	}
	return &officialUpdate{Version: version, Size: zipAsset.Size, SHA256: strings.ToLower(digest)}, nil
}

func updateZIPName(version string) string {
	return "OCLR-Windows-x64-v" + version + ".zip"
}

func updateAssetURL(version string) string {
	return updateAssetBase + "v" + version + "/" + updateZIPName(version)
}

func openUpdateResource(ctx context.Context, client *http.Client, address string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "OCLR-stream-overlay-updater")
	if address == updateReleaseAPI {
		req.Header.Set("Accept", "application/vnd.github+json")
	}
	resp, err := client.Do(req)
	if err != nil {
		// Redirect URLs can include temporary signed query parameters.
		var requestErr *url.Error
		if errors.As(err, &requestErr) {
			err = requestErr.Err
		}
		return nil, fmt.Errorf("无法连接到 GitHub：%w", err)
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("GitHub 返回 HTTP %d", resp.StatusCode)
	}
	return resp, nil
}

func readUpdateResource(ctx context.Context, client *http.Client, address string, limit int64) ([]byte, error) {
	resp, err := openUpdateResource(ctx, client, address)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if int64(len(b)) > limit {
		return nil, errors.New("GitHub 响应超过长度限制")
	}
	return b, err
}

type downloadProgressWriter struct {
	received, total int64
	lastReport      time.Time
	report          func(int64, int64)
}

func (w *downloadProgressWriter) Write(b []byte) (int, error) {
	w.received += int64(len(b))
	now := time.Now()
	if w.received < w.total && now.Sub(w.lastReport) >= 350*time.Millisecond {
		w.lastReport = now
		w.report(w.received, w.total)
	}
	return len(b), nil
}

func downloadOfficialUpdate(ctx context.Context, update *officialUpdate, directory string, progress func(received, total int64)) (string, error) {
	return fetchWindowsUpdate(ctx, updateHTTPClient, update, directory, progress)
}

func fetchWindowsUpdate(ctx context.Context, client *http.Client, update *officialUpdate, directory string, progress func(received, total int64)) (string, error) {
	resp, err := openUpdateResource(ctx, client, updateAssetURL(update.Version))
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.ContentLength >= 0 && resp.ContentLength != update.Size {
		return "", errors.New("下载大小与发布信息不匹配")
	}
	file, err := os.CreateTemp(directory, "update-*.zip")
	if err != nil {
		return "", err
	}
	keep := false
	defer func() {
		if !keep {
			_ = file.Close()
			_ = os.Remove(file.Name())
		}
	}()
	hash := sha256.New()
	writers := []io.Writer{file, hash}
	if progress != nil {
		progress(0, update.Size)
		writers = append(writers, &downloadProgressWriter{total: update.Size, lastReport: time.Now(), report: progress})
	}
	n, err := io.Copy(io.MultiWriter(writers...), io.LimitReader(resp.Body, update.Size+1))
	if err != nil {
		return "", err
	}
	if n != update.Size || hex.EncodeToString(hash.Sum(nil)) != update.SHA256 {
		return "", errors.New("下载的更新包未通过 SHA-256 或长度校验")
	}
	if err := file.Close(); err != nil {
		return "", err
	}
	keep = true
	if progress != nil {
		progress(n, update.Size)
	}
	return file.Name(), nil
}
