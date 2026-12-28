using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Windows.Forms;

[assembly: AssemblyTitle("Штаб дня")]
[assembly: AssemblyDescription("Штаб дня — личный десктоп-планировщик с синхронизацией iCloud и Telegram")]
[assembly: AssemblyProduct("Штаб дня (Day HQ)")]
[assembly: AssemblyVersion("1.3.0.0")]
[assembly: AssemblyFileVersion("1.3.0.0")]

namespace DayHQDesktop
{
    internal static class Program
    {
        private const string BaseAppUrl = "https://enfixaep.github.io/day-hq/";
        private const string ConnectedMarkerFile = ".dayhq-profile-connected";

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

                if (!string.IsNullOrEmpty(browserExe))
                {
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
                    Process.Start(psi);

                    if (needsBootstrapAuth && !string.Equals(targetUrl, BaseAppUrl, StringComparison.Ordinal))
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
                    Match m = Regex.Match(json, "\"secretKey\"\\s*:\\s*\"([^\"]+)\"");
                    if (m.Success && !string.IsNullOrWhiteSpace(m.Groups[1].Value))
                    {
                        return BaseAppUrl + "#auth=" + Uri.EscapeDataString(m.Groups[1].Value.Trim());
                    }
                }
            }
            catch
            {
                // Proceed with base URL if local config is unavailable
            }
            return BaseAppUrl;
        }

        private static string FindAppHostExecutable()
        {
            string[] candidates = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe")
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
    }
}
