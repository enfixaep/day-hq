using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Штаб дня")]
[assembly: AssemblyDescription("Штаб дня — личный десктоп-планировщик с синхронизацией iCloud и Telegram")]
[assembly: AssemblyProduct("Штаб дня (Day HQ)")]
[assembly: AssemblyVersion("1.4.0.0")]
[assembly: AssemblyFileVersion("1.4.0.0")]

namespace DayHQDesktop
{
    internal static class Program
    {
        private const string BaseAppUrl = "https://enfixaep.github.io/day-hq/";
        private const string ConnectedMarkerFile = ".dayhq-profile-connected";
        private const int ReachabilityTimeoutMs = 2500;
        private const int ProfileInitWaitMs = 4000;

        [STAThread]
        private static void Main(string[] args)
        {
            try
            {
                bool forceReauth = args != null && args.Any(a =>
                    string.Equals(a, "--reauth", StringComparison.OrdinalIgnoreCase));

                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string profileDir = Path.Combine(localAppData, "DayHQ", "Profile");
                Directory.CreateDirectory(profileDir);

                string markerPath = Path.Combine(profileDir, ConnectedMarkerFile);
                bool needsBootstrapAuth = forceReauth || !File.Exists(markerPath);

                string browserExe = FindAppHostExecutable();
                string targetUrl = needsBootstrapAuth ? BuildBootstrapLaunchUrl() : BaseAppUrl;
                bool hasBootstrapSecret = needsBootstrapAuth && !string.Equals(targetUrl, BaseAppUrl, StringComparison.Ordinal);

                if (!string.IsNullOrEmpty(browserExe))
                {
                    // Check origin reachability before sealing the connected marker so an offline first launch
                    // never permanently locks out automatic #auth= bootstrap on the next online launch.
                    bool originReachable = hasBootstrapSecret && IsAppOriginReachable(BaseAppUrl);

                    var psi = new ProcessStartInfo
                    {
                        FileName = browserExe,
                        Arguments = string.Format(
                            "--app=\"{0}\" --user-data-dir=\"{1}\" --window-size=1320,860 --no-first-run --no-default-browser-check",
                            targetUrl,
                            profileDir
                        ),
                        UseShellExecute = false
                    };
                    Process proc = Process.Start(psi);

                    if (hasBootstrapSecret && originReachable && WaitForProfileInitialized(proc, profileDir, ProfileInitWaitMs))
                    {
                        try
                        {
                            File.WriteAllText(markerPath, DateTime.UtcNow.ToString("O"));
                        }
                        catch
                        {
                            // Non-fatal: marker write failure only means next launch may re-bootstrap
                        }
                    }
                    return;
                }

                // Fallback to default system browser if Edge/Chrome is relocated (never leak secret into external browser URL)
                Process.Start(new ProcessStartInfo
                {
                    FileName = BaseAppUrl,
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Не удалось запустить «Штаб дня»:\n" + ex.Message,
                    "Штаб дня",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private static string BuildBootstrapLaunchUrl()
        {
            try
            {
                string userHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                string secretsPath = Path.Combine(userHome, ".gemini", "config", "day-hq-secrets.json");
                if (File.Exists(secretsPath))
                {
                    string json = File.ReadAllText(secretsPath);
                    string secretKey;
                    string webAppUrl;
                    if (TryParseSecretConfig(json, out secretKey, out webAppUrl) && !string.IsNullOrWhiteSpace(secretKey))
                    {
                        return BaseAppUrl + "#auth=" + Uri.EscapeDataString(secretKey.Trim());
                    }
                }
            }
            catch
            {
                // Proceed with base URL if local config is unavailable
            }
            return BaseAppUrl;
        }

        internal static bool TryParseSecretConfig(string json, out string secretKey, out string webAppUrl)
        {
            secretKey = null;
            webAppUrl = null;
            if (string.IsNullOrWhiteSpace(json))
            {
                return false;
            }
            try
            {
                var serializer = new JavaScriptSerializer();
                var parsed = serializer.Deserialize<Dictionary<string, object>>(json);
                if (parsed == null)
                {
                    return false;
                }

                object rawKey;
                if (parsed.TryGetValue("secretKey", out rawKey) && rawKey is string)
                {
                    string trimmed = ((string)rawKey).Trim();
                    if (!string.IsNullOrEmpty(trimmed))
                    {
                        secretKey = trimmed;
                    }
                }

                object rawUrl;
                if (parsed.TryGetValue("webAppUrl", out rawUrl) && rawUrl is string)
                {
                    string trimmedUrl = ((string)rawUrl).Trim();
                    if (!string.IsNullOrEmpty(trimmedUrl))
                    {
                        webAppUrl = trimmedUrl;
                    }
                }

                return !string.IsNullOrEmpty(secretKey);
            }
            catch
            {
                return false;
            }
        }

        private static bool IsAppOriginReachable(string url)
        {
            try
            {
                // Ensure TLS 1.2 is enabled on .NET Framework 4.x
                ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "HEAD";
                req.Timeout = ReachabilityTimeoutMs;
                req.ReadWriteTimeout = ReachabilityTimeoutMs;
                req.AllowAutoRedirect = true;
                req.UserAgent = "DayHQLauncher/1.4";
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    int code = (int)resp.StatusCode;
                    return code >= 200 && code < 400;
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool WaitForProfileInitialized(Process proc, string profileDir, int maxWaitMs)
        {
            string localStorageDir = Path.Combine(profileDir, "Default", "Local Storage", "leveldb");
            string indexedDbDir = Path.Combine(profileDir, "Default", "IndexedDB");
            var sw = Stopwatch.StartNew();

            while (sw.ElapsedMilliseconds < maxWaitMs)
            {
                if (proc != null && proc.HasExited && proc.ExitCode != 0)
                {
                    return false;
                }
                if (Directory.Exists(localStorageDir) || Directory.Exists(indexedDbDir))
                {
                    // Allow a brief settle window so Chromium finishes writing initial localStorage keys
                    Thread.Sleep(250);
                    return proc == null || !proc.HasExited || proc.ExitCode == 0;
                }
                Thread.Sleep(200);
            }

            return (Directory.Exists(localStorageDir) || Directory.Exists(indexedDbDir))
                && (proc == null || !proc.HasExited || proc.ExitCode == 0);
        }

        internal static string FindAppHostExecutable()
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);

            var candidates = new List<string>
            {
                Path.Combine(programFilesX86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(programFiles, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(localAppData, @"Microsoft\Edge\Application\msedge.exe"),
                ReadRegistryAppPath("msedge.exe"),
                Path.Combine(programFiles, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(programFilesX86, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(localAppData, @"Google\Chrome\Application\chrome.exe"),
                ReadRegistryAppPath("chrome.exe")
            };

            foreach (string path in candidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                {
                    return path;
                }
            }
            return null;
        }

        private static string ReadRegistryAppPath(string exeName)
        {
            string subKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exeName;
            foreach (RegistryKey root in new[] { Registry.CurrentUser, Registry.LocalMachine })
            {
                try
                {
                    using (RegistryKey key = root.OpenSubKey(subKey))
                    {
                        if (key == null) continue;
                        string raw = key.GetValue(null) as string;
                        if (!string.IsNullOrWhiteSpace(raw))
                        {
                            string cleaned = raw.Trim().Trim('"');
                            if (File.Exists(cleaned))
                            {
                                return cleaned;
                            }
                        }
                    }
                }
                catch
                {
                    // Ignore registry access errors
                }
            }
            return null;
        }
    }
}
