using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace MusicPlayerServerPanel
{
    internal static class NativeMethods
    {
        [DllImport("user32.dll")]
        internal static extern bool SetProcessDPIAware();
    }

    internal class ServerConfigModel
    {
        public string host = "0.0.0.0";
        public int port = 8080;
        public bool https = false;
        public string musicDir = "music";
        public string inviteCode = "";
        public bool autoOpenBrowser = false;
        public string corsOrigins = "";
        public string sessionSecret = "";
    }

    internal class UserRowModel
    {
        public int Id;
        public string Username;
        public string CreatedAt;
        public int FavoritesCount;
        public int PlaylistsCount;
        public int OnlineCount;
        public int SyncedCount;
        public List<Dictionary<string, object>> OnlineDevices = new List<Dictionary<string, object>>();
        public List<Dictionary<string, object>> SavedCalibrations = new List<Dictionary<string, object>>();
    }

    public class MainForm : Form
    {
        // Dark Studio Palette
        private static readonly Color BgRoot = Color.FromArgb(15, 18, 25);
        private static readonly Color BgSidebar = Color.FromArgb(20, 24, 34);
        private static readonly Color BgCard = Color.FromArgb(27, 32, 45);
        private static readonly Color BgInput = Color.FromArgb(18, 22, 31);
        private static readonly Color BorderSubtle = Color.FromArgb(44, 52, 70);
        private static readonly Color TextPrimary = Color.FromArgb(241, 245, 249);
        private static readonly Color TextMuted = Color.FromArgb(148, 163, 184);
        private static readonly Color AccentRed = Color.FromArgb(250, 36, 60);
        private static readonly Color AccentGreen = Color.FromArgb(34, 197, 94);
        private static readonly Color AccentAmber = Color.FromArgb(245, 158, 11);
        private static readonly Color BtnNeutral = Color.FromArgb(38, 46, 64);

        private readonly string _appRoot;
        private readonly string _configPath;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        private ServerConfigModel _config = new ServerConfigModel();
        private Process _serverProc = null;
        private string _adminToken = "";
        private string _activeProtocol = "http";
        private string _activeHost = "0.0.0.0";
        private int _activePort = 8080;
        private bool _isStopping = false;
        private List<UserRowModel> _users = new List<UserRowModel>();

        // Sidebar & Header controls
        private Button _navDashboardBtn;
        private Button _navSettingsBtn;
        private Button _navUsersBtn;
        private Label _headerStatusDot;
        private Label _headerStatusText;
        private Label _headerUrlLabel;

        // Content Panels
        private Panel _pageDashboard;
        private Panel _pageSettings;
        private Panel _pageUsers;

        // Dashboard controls
        private Label _tileStateVal;
        private Label _tileStateSub;
        private Label _tileEndpointVal;
        private Label _tileEndpointSub;
        private Label _tileSongsVal;
        private Label _tileUsersVal;
        private Button _btnStart;
        private Button _btnStop;
        private Button _btnRestart;
        private Button _btnOpenBrowser;
        private Button _btnRescan;
        private ComboBox _cmbLanUrls;
        private TextBox _txtDashInvite;
        private RichTextBox _txtConsole;

        // Settings controls
        private ComboBox _cmbHost;
        private NumericUpDown _numPort;
        private CheckBox _chkHttps;
        private TextBox _txtMusicDir;
        private TextBox _txtInviteCode;
        private TextBox _txtCors;
        private CheckBox _chkAutoOpen;
        private Label _lblSettingsMsg;

        // Users controls
        private DataGridView _gridUsers;
        private Label _lblUsersHeader;
        private RichTextBox _txtUserDetails;
        private Button _btnKickUser;

        private System.Windows.Forms.Timer _pollTimer;
        private bool _pollBusy = false;

        public MainForm()
        {
            try
            {
                // Enable TLS 1.2 (3072) and TLS 1.3 (12288) for .NET Framework 4.x -> Node.js HTTPS
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)12288;
            }
            catch
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
            }
            ServicePointManager.ServerCertificateValidationCallback = delegate { return true; };

            _appRoot = ResolveAppRoot();
            _configPath = Path.Combine(_appRoot, "server.config.json");

            Text = "Music Player — Server Control Panel";
            Size = new Size(1060, 700);
            MinimumSize = new Size(920, 600);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = BgRoot;
            ForeColor = TextPrimary;
            Font = new Font("Segoe UI", 9.5F, FontStyle.Regular);

            BuildLayout();
            LoadConfigFromDisk();
            PopulateSettingsControls();
            RefreshDashboardUrls();
            UpdateServerControlStates(false);

            _pollTimer = new System.Windows.Forms.Timer();
            _pollTimer.Interval = 2500;
            _pollTimer.Tick += OnPollTimerTick;
            _pollTimer.Start();

            Shown += delegate { RefreshUsersAsync(); };
            FormClosing += OnFormClosing;
        }

        private string ResolveAppRoot()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            if (File.Exists(Path.Combine(exeDir, "server.js")))
            {
                return exeDir;
            }
            DirectoryInfo parent = Directory.GetParent(exeDir.TrimEnd(Path.DirectorySeparatorChar));
            if (parent != null && File.Exists(Path.Combine(parent.FullName, "server.js")))
            {
                return parent.FullName;
            }
            return exeDir;
        }

        private void BuildLayout()
        {
            // Left Sidebar
            Panel sidebar = new Panel();
            sidebar.Dock = DockStyle.Left;
            sidebar.Width = 215;
            sidebar.BackColor = BgSidebar;
            sidebar.Padding = new Padding(14, 18, 14, 14);

            Label brandTitle = new Label();
            brandTitle.Text = "Music Server";
            brandTitle.Font = new Font("Segoe UI Semibold", 13.5F, FontStyle.Bold);
            brandTitle.ForeColor = TextPrimary;
            brandTitle.AutoSize = true;
            brandTitle.Location = new Point(16, 18);

            Label brandSub = new Label();
            brandSub.Text = "Control & Sync Panel";
            brandSub.Font = new Font("Segoe UI", 8.5F);
            brandSub.ForeColor = AccentRed;
            brandSub.AutoSize = true;
            brandSub.Location = new Point(17, 45);

            _navDashboardBtn = CreateNavButton("  Dashboard & Logs", 86);
            _navSettingsBtn = CreateNavButton("  Server Settings", 132);
            _navUsersBtn = CreateNavButton("  Users & Devices", 178);

            _navDashboardBtn.Click += delegate { SwitchPage("dashboard"); };
            _navSettingsBtn.Click += delegate { SwitchPage("settings"); };
            _navUsersBtn.Click += delegate { SwitchPage("users"); RefreshUsersAsync(); };

            Label rootLbl = new Label();
            rootLbl.Text = "Project Folder:\n" + _appRoot;
            rootLbl.Font = new Font("Segoe UI", 7.8F);
            rootLbl.ForeColor = TextMuted;
            rootLbl.Dock = DockStyle.Bottom;
            rootLbl.Height = 56;
            rootLbl.Padding = new Padding(4, 0, 4, 4);

            sidebar.Controls.Add(rootLbl);
            sidebar.Controls.Add(_navUsersBtn);
            sidebar.Controls.Add(_navSettingsBtn);
            sidebar.Controls.Add(_navDashboardBtn);
            sidebar.Controls.Add(brandSub);
            sidebar.Controls.Add(brandTitle);

            // Top Status Header
            Panel topBar = new Panel();
            topBar.Dock = DockStyle.Top;
            topBar.Height = 54;
            topBar.BackColor = BgSidebar;
            topBar.Padding = new Padding(18, 0, 18, 0);

            _headerStatusDot = new Label();
            _headerStatusDot.Text = "●";
            _headerStatusDot.Font = new Font("Segoe UI", 12F, FontStyle.Bold);
            _headerStatusDot.ForeColor = TextMuted;
            _headerStatusDot.AutoSize = true;
            _headerStatusDot.Location = new Point(18, 15);

            _headerStatusText = new Label();
            _headerStatusText.Text = "Server Stopped";
            _headerStatusText.Font = new Font("Segoe UI Semibold", 10.5F, FontStyle.Bold);
            _headerStatusText.ForeColor = TextPrimary;
            _headerStatusText.AutoSize = true;
            _headerStatusText.Location = new Point(38, 17);

            _headerUrlLabel = new Label();
            _headerUrlLabel.Text = "";
            _headerUrlLabel.Font = new Font("Consolas", 9.5F);
            _headerUrlLabel.ForeColor = TextMuted;
            _headerUrlLabel.AutoSize = true;
            _headerUrlLabel.Location = new Point(200, 19);

            Panel divider = new Panel();
            divider.Dock = DockStyle.Bottom;
            divider.Height = 1;
            divider.BackColor = BorderSubtle;

            topBar.Controls.Add(divider);
            topBar.Controls.Add(_headerUrlLabel);
            topBar.Controls.Add(_headerStatusText);
            topBar.Controls.Add(_headerStatusDot);

            // Right Main Container
            Panel mainContainer = new Panel();
            mainContainer.Dock = DockStyle.Fill;
            mainContainer.BackColor = BgRoot;

            _pageDashboard = BuildDashboardPage();
            _pageSettings = BuildSettingsPage();
            _pageUsers = BuildUsersPage();

            mainContainer.Controls.Add(_pageUsers);
            mainContainer.Controls.Add(_pageSettings);
            mainContainer.Controls.Add(_pageDashboard);
            mainContainer.Controls.Add(topBar);

            Controls.Add(mainContainer);
            Controls.Add(sidebar);

            SwitchPage("dashboard");
        }

        private Button CreateNavButton(string text, int top)
        {
            Button btn = new Button();
            btn.Text = text;
            btn.Location = new Point(12, top);
            btn.Size = new Size(190, 38);
            btn.FlatStyle = FlatStyle.Flat;
            btn.FlatAppearance.BorderSize = 0;
            btn.TextAlign = ContentAlignment.MiddleLeft;
            btn.Font = new Font("Segoe UI Semibold", 9.8F);
            btn.ForeColor = TextMuted;
            btn.BackColor = Color.Transparent;
            btn.Cursor = Cursors.Hand;
            return btn;
        }

        private Button CreateActionButton(string text, Color bg, Color fg, int width)
        {
            Button btn = new Button();
            btn.Text = text;
            btn.Size = new Size(width, 35);
            btn.FlatStyle = FlatStyle.Flat;
            btn.FlatAppearance.BorderColor = BorderSubtle;
            btn.FlatAppearance.BorderSize = (bg == BtnNeutral) ? 1 : 0;
            btn.BackColor = bg;
            btn.ForeColor = fg;
            btn.Font = new Font("Segoe UI Semibold", 9.2F);
            btn.Cursor = Cursors.Hand;
            return btn;
        }

        private Panel CreateMetricTile(string title, out Label valueLbl, out Label subLbl)
        {
            Panel p = new Panel();
            p.BackColor = BgCard;
            p.Padding = new Padding(12);
            p.Margin = new Padding(0, 0, 10, 0);
            p.Dock = DockStyle.Fill;

            Label lblTitle = new Label();
            lblTitle.Text = title.ToUpperInvariant();
            lblTitle.Font = new Font("Segoe UI Semibold", 7.8F);
            lblTitle.ForeColor = TextMuted;
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(12, 10);

            valueLbl = new Label();
            valueLbl.Text = "--";
            valueLbl.Font = new Font("Segoe UI Semibold", 13F, FontStyle.Bold);
            valueLbl.ForeColor = TextPrimary;
            valueLbl.AutoSize = true;
            valueLbl.Location = new Point(12, 30);

            subLbl = new Label();
            subLbl.Text = "";
            subLbl.Font = new Font("Segoe UI", 8.2F);
            subLbl.ForeColor = TextMuted;
            subLbl.AutoSize = true;
            subLbl.Location = new Point(12, 57);

            p.Controls.Add(subLbl);
            p.Controls.Add(valueLbl);
            p.Controls.Add(lblTitle);
            return p;
        }

        private Panel BuildDashboardPage()
        {
            Panel page = new Panel();
            page.Dock = DockStyle.Fill;
            page.Padding = new Padding(18);
            page.BackColor = BgRoot;

            // Metric tiles row
            TableLayoutPanel tiles = new TableLayoutPanel();
            tiles.Dock = DockStyle.Top;
            tiles.Height = 88;
            tiles.ColumnCount = 4;
            tiles.RowCount = 1;
            for (int i = 0; i < 4; i++)
            {
                tiles.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 25F));
            }
            tiles.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));

            Label dummy1, dummy2;
            tiles.Controls.Add(CreateMetricTile("Server Status", out _tileStateVal, out _tileStateSub), 0, 0);
            tiles.Controls.Add(CreateMetricTile("Active Endpoint", out _tileEndpointVal, out _tileEndpointSub), 1, 0);
            tiles.Controls.Add(CreateMetricTile("Music Library", out _tileSongsVal, out dummy1), 2, 0);
            tiles.Controls.Add(CreateMetricTile("Accounts & Sync", out _tileUsersVal, out dummy2), 3, 0);
            dummy1.Text = "Indexed audio tracks";
            dummy2.Text = "Online / Synced devices";

            // Action Buttons Bar
            FlowLayoutPanel actionBar = new FlowLayoutPanel();
            actionBar.Dock = DockStyle.Top;
            actionBar.Height = 52;
            actionBar.Padding = new Padding(0, 12, 0, 0);
            actionBar.WrapContents = false;

            _btnStart = CreateActionButton("▶ Start Server", AccentGreen, Color.Black, 130);
            _btnStop = CreateActionButton("■ Stop Server", AccentRed, Color.White, 125);
            _btnRestart = CreateActionButton("↻ Restart", BtnNeutral, TextPrimary, 100);
            _btnOpenBrowser = CreateActionButton("🌐 Open Player", BtnNeutral, TextPrimary, 130);
            _btnRescan = CreateActionButton("🔄 Rescan Music", BtnNeutral, TextPrimary, 135);

            _btnStart.Margin = new Padding(0, 0, 8, 0);
            _btnStop.Margin = new Padding(0, 0, 8, 0);
            _btnRestart.Margin = new Padding(0, 0, 8, 0);
            _btnOpenBrowser.Margin = new Padding(0, 0, 8, 0);

            _btnStart.Click += delegate { StartServer(); };
            _btnStop.Click += delegate { StopServerAsync(null); };
            _btnRestart.Click += delegate { RestartServer(); };
            _btnOpenBrowser.Click += delegate { OpenPlayerInBrowser(); };
            _btnRescan.Click += delegate { RescanLibraryAsync(); };

            actionBar.Controls.Add(_btnStart);
            actionBar.Controls.Add(_btnStop);
            actionBar.Controls.Add(_btnRestart);
            actionBar.Controls.Add(_btnOpenBrowser);
            actionBar.Controls.Add(_btnRescan);

            // Quick Connect & Invite Card
            Panel shareCard = new Panel();
            shareCard.Dock = DockStyle.Top;
            shareCard.Height = 76;
            shareCard.BackColor = BgCard;
            shareCard.Margin = new Padding(0, 10, 0, 10);
            shareCard.Padding = new Padding(12);

            Label lblLan = new Label();
            lblLan.Text = "LAN URL (Share with Mac / iPhone / iPad / Windows):";
            lblLan.Font = new Font("Segoe UI Semibold", 8.2F);
            lblLan.ForeColor = TextMuted;
            lblLan.AutoSize = true;
            lblLan.Location = new Point(12, 10);

            _cmbLanUrls = new ComboBox();
            _cmbLanUrls.DropDownStyle = ComboBoxStyle.DropDownList;
            _cmbLanUrls.BackColor = BgInput;
            _cmbLanUrls.ForeColor = TextPrimary;
            _cmbLanUrls.FlatStyle = FlatStyle.Flat;
            _cmbLanUrls.Font = new Font("Consolas", 9.2F);
            _cmbLanUrls.Location = new Point(12, 32);
            _cmbLanUrls.Size = new Size(300, 26);

            Button btnCopyUrl = CreateActionButton("Copy URL", BtnNeutral, TextPrimary, 88);
            btnCopyUrl.Height = 28;
            btnCopyUrl.Location = new Point(320, 31);
            btnCopyUrl.Click += delegate
            {
                if (_cmbLanUrls.SelectedItem != null)
                {
                    Clipboard.SetText(_cmbLanUrls.SelectedItem.ToString());
                    AppendLog("[Panel] Copied URL to clipboard: " + _cmbLanUrls.SelectedItem.ToString());
                }
            };

            Label lblInv = new Label();
            lblInv.Text = "Sign-Up Invite Code:";
            lblInv.Font = new Font("Segoe UI Semibold", 8.2F);
            lblInv.ForeColor = TextMuted;
            lblInv.AutoSize = true;
            lblInv.Location = new Point(430, 10);

            _txtDashInvite = new TextBox();
            _txtDashInvite.ReadOnly = true;
            _txtDashInvite.BackColor = BgInput;
            _txtDashInvite.ForeColor = TextPrimary;
            _txtDashInvite.BorderStyle = BorderStyle.FixedSingle;
            _txtDashInvite.Font = new Font("Consolas", 9.2F);
            _txtDashInvite.Location = new Point(430, 32);
            _txtDashInvite.Size = new Size(195, 25);

            Button btnCopyInv = CreateActionButton("Copy", BtnNeutral, TextPrimary, 64);
            btnCopyInv.Height = 28;
            btnCopyInv.Location = new Point(632, 31);
            btnCopyInv.Click += delegate
            {
                if (!string.IsNullOrEmpty(_txtDashInvite.Text))
                {
                    Clipboard.SetText(_txtDashInvite.Text);
                    AppendLog("[Panel] Invite code copied to clipboard.");
                }
            };

            Button btnRegenInv = CreateActionButton("New Code", BtnNeutral, TextPrimary, 86);
            btnRegenInv.Height = 28;
            btnRegenInv.Location = new Point(702, 31);
            btnRegenInv.Click += delegate { RegenerateInviteCode(); };

            shareCard.Controls.Add(btnRegenInv);
            shareCard.Controls.Add(btnCopyInv);
            shareCard.Controls.Add(_txtDashInvite);
            shareCard.Controls.Add(lblInv);
            shareCard.Controls.Add(btnCopyUrl);
            shareCard.Controls.Add(_cmbLanUrls);
            shareCard.Controls.Add(lblLan);

            // Spacer
            Panel spacer1 = new Panel();
            spacer1.Dock = DockStyle.Top;
            spacer1.Height = 10;

            // Console Log Header + RichTextBox
            Panel logHeader = new Panel();
            logHeader.Dock = DockStyle.Top;
            logHeader.Height = 32;

            Label lblLog = new Label();
            lblLog.Text = "LIVE SERVER CONSOLE";
            lblLog.Font = new Font("Segoe UI Semibold", 8.2F);
            lblLog.ForeColor = TextMuted;
            lblLog.AutoSize = true;
            lblLog.Location = new Point(2, 8);

            Button btnClearLog = CreateActionButton("Clear Log", BtnNeutral, TextMuted, 82);
            btnClearLog.Height = 24;
            btnClearLog.Dock = DockStyle.Right;
            btnClearLog.Click += delegate { _txtConsole.Clear(); };

            logHeader.Controls.Add(btnClearLog);
            logHeader.Controls.Add(lblLog);

            _txtConsole = new RichTextBox();
            _txtConsole.Dock = DockStyle.Fill;
            _txtConsole.BackColor = Color.FromArgb(11, 13, 19);
            _txtConsole.ForeColor = Color.FromArgb(203, 213, 225);
            _txtConsole.BorderStyle = BorderStyle.FixedSingle;
            _txtConsole.Font = new Font("Consolas", 9.2F);
            _txtConsole.ReadOnly = true;
            _txtConsole.WordWrap = false;

            Panel spacer2 = new Panel();
            spacer2.Dock = DockStyle.Top;
            spacer2.Height = 10;

            page.Controls.Add(_txtConsole);
            page.Controls.Add(logHeader);
            page.Controls.Add(spacer2);
            page.Controls.Add(shareCard);
            page.Controls.Add(spacer1);
            page.Controls.Add(actionBar);
            page.Controls.Add(tiles);

            return page;
        }

        private Panel BuildSettingsPage()
        {
            Panel page = new Panel();
            page.Dock = DockStyle.Fill;
            page.Padding = new Padding(22);
            page.BackColor = BgRoot;
            page.AutoScroll = true;

            Label heading = new Label();
            heading.Text = "Server Configuration";
            heading.Font = new Font("Segoe UI Semibold", 14F, FontStyle.Bold);
            heading.ForeColor = TextPrimary;
            heading.AutoSize = true;
            heading.Location = new Point(22, 18);

            Label sub = new Label();
            sub.Text = "Saved to server.config.json. No command-line prompts are required anymore.";
            sub.ForeColor = TextMuted;
            sub.AutoSize = true;
            sub.Location = new Point(22, 48);

            Panel card = new Panel();
            card.BackColor = BgCard;
            card.Location = new Point(22, 82);
            card.Size = new Size(740, 410);
            card.Padding = new Padding(20);

            int y = 20;

            // Bind Host
            AddFieldLabel(card, "Bind IP Address / Network Interface:", 20, y);
            _cmbHost = new ComboBox();
            _cmbHost.BackColor = BgInput;
            _cmbHost.ForeColor = TextPrimary;
            _cmbHost.FlatStyle = FlatStyle.Flat;
            _cmbHost.Font = new Font("Consolas", 9.8F);
            _cmbHost.Location = new Point(240, y - 3);
            _cmbHost.Size = new Size(280, 28);
            PopulateHostChoices();
            card.Controls.Add(_cmbHost);

            y += 44;

            // Port
            AddFieldLabel(card, "Server Port (Single Port):", 20, y);
            _numPort = new NumericUpDown();
            _numPort.Minimum = 1;
            _numPort.Maximum = 65535;
            _numPort.Value = 8080;
            _numPort.BackColor = BgInput;
            _numPort.ForeColor = TextPrimary;
            _numPort.BorderStyle = BorderStyle.FixedSingle;
            _numPort.Font = new Font("Consolas", 10F);
            _numPort.Location = new Point(240, y - 2);
            _numPort.Size = new Size(120, 28);
            card.Controls.Add(_numPort);

            y += 44;

            // HTTPS
            AddFieldLabel(card, "Protocol Security:", 20, y);
            _chkHttps = new CheckBox();
            _chkHttps.Text = "Enable Single-Port HTTPS (needed for phone/iPad mic auto-calibration over Wi-Fi)";
            _chkHttps.ForeColor = TextPrimary;
            _chkHttps.AutoSize = true;
            _chkHttps.Location = new Point(240, y);
            card.Controls.Add(_chkHttps);

            y += 44;

            // Music Directory
            AddFieldLabel(card, "Music Library Folder:", 20, y);
            _txtMusicDir = new TextBox();
            _txtMusicDir.BackColor = BgInput;
            _txtMusicDir.ForeColor = TextPrimary;
            _txtMusicDir.BorderStyle = BorderStyle.FixedSingle;
            _txtMusicDir.Font = new Font("Segoe UI", 9.5F);
            _txtMusicDir.Location = new Point(240, y - 2);
            _txtMusicDir.Size = new Size(370, 26);
            card.Controls.Add(_txtMusicDir);

            Button btnBrowse = CreateActionButton("Browse…", BtnNeutral, TextPrimary, 92);
            btnBrowse.Height = 27;
            btnBrowse.Location = new Point(620, y - 3);
            btnBrowse.Click += delegate
            {
                using (FolderBrowserDialog fbd = new FolderBrowserDialog())
                {
                    fbd.Description = "Select your Music Library folder";
                    string cur = Path.IsPathRooted(_txtMusicDir.Text)
                        ? _txtMusicDir.Text
                        : Path.Combine(_appRoot, _txtMusicDir.Text);
                    if (Directory.Exists(cur)) fbd.SelectedPath = cur;
                    if (fbd.ShowDialog(this) == DialogResult.OK)
                    {
                        _txtMusicDir.Text = fbd.SelectedPath;
                    }
                }
            };
            card.Controls.Add(btnBrowse);

            y += 46;

            // Invite Code
            AddFieldLabel(card, "Account Sign-Up Invite Code:", 20, y);
            _txtInviteCode = new TextBox();
            _txtInviteCode.BackColor = BgInput;
            _txtInviteCode.ForeColor = TextPrimary;
            _txtInviteCode.BorderStyle = BorderStyle.FixedSingle;
            _txtInviteCode.Font = new Font("Consolas", 9.5F);
            _txtInviteCode.Location = new Point(240, y - 2);
            _txtInviteCode.Size = new Size(370, 26);
            card.Controls.Add(_txtInviteCode);

            Button btnGenCode = CreateActionButton("Generate", BtnNeutral, TextPrimary, 92);
            btnGenCode.Height = 27;
            btnGenCode.Location = new Point(620, y - 3);
            btnGenCode.Click += delegate { _txtInviteCode.Text = GenerateRandomHex(12); };
            card.Controls.Add(btnGenCode);

            y += 46;

            // CORS Origins
            AddFieldLabel(card, "CORS Origins (optional):", 20, y);
            _txtCors = new TextBox();
            _txtCors.BackColor = BgInput;
            _txtCors.ForeColor = TextPrimary;
            _txtCors.BorderStyle = BorderStyle.FixedSingle;
            _txtCors.Font = new Font("Consolas", 9.2F);
            _txtCors.Location = new Point(240, y - 2);
            _txtCors.Size = new Size(472, 26);
            card.Controls.Add(_txtCors);

            y += 44;

            // Auto Open Browser
            AddFieldLabel(card, "Startup Behavior:", 20, y);
            _chkAutoOpen = new CheckBox();
            _chkAutoOpen.Text = "Automatically open Music Player in browser when server starts";
            _chkAutoOpen.ForeColor = TextPrimary;
            _chkAutoOpen.AutoSize = true;
            _chkAutoOpen.Location = new Point(240, y);
            card.Controls.Add(_chkAutoOpen);

            y += 52;

            Button btnSave = CreateActionButton("Save Settings", BtnNeutral, TextPrimary, 145);
            btnSave.Location = new Point(240, y);
            btnSave.Click += delegate
            {
                if (SaveSettingsFromUi())
                {
                    _lblSettingsMsg.Text = "Settings saved to server.config.json.";
                    _lblSettingsMsg.ForeColor = AccentGreen;
                }
            };

            Button btnSaveRestart = CreateActionButton("Save && Restart Server", AccentRed, Color.White, 185);
            btnSaveRestart.Location = new Point(395, y);
            btnSaveRestart.Click += delegate
            {
                if (SaveSettingsFromUi())
                {
                    _lblSettingsMsg.Text = "Settings saved. Restarting server...";
                    _lblSettingsMsg.ForeColor = AccentAmber;
                    RestartServer();
                }
            };

            _lblSettingsMsg = new Label();
            _lblSettingsMsg.Text = "";
            _lblSettingsMsg.AutoSize = true;
            _lblSettingsMsg.Location = new Point(240, y + 42);

            card.Controls.Add(_lblSettingsMsg);
            card.Controls.Add(btnSaveRestart);
            card.Controls.Add(btnSave);

            page.Controls.Add(card);
            page.Controls.Add(sub);
            page.Controls.Add(heading);
            return page;
        }

        private void AddFieldLabel(Panel parent, string text, int x, int y)
        {
            Label lbl = new Label();
            lbl.Text = text;
            lbl.ForeColor = TextMuted;
            lbl.Font = new Font("Segoe UI Semibold", 9F);
            lbl.AutoSize = true;
            lbl.Location = new Point(x, y + 2);
            parent.Controls.Add(lbl);
        }

        private Panel BuildUsersPage()
        {
            Panel page = new Panel();
            page.Dock = DockStyle.Fill;
            page.Padding = new Padding(18);
            page.BackColor = BgRoot;

            Panel headerBar = new Panel();
            headerBar.Dock = DockStyle.Top;
            headerBar.Height = 46;

            _lblUsersHeader = new Label();
            _lblUsersHeader.Text = "Registered Users & Connected Devices";
            _lblUsersHeader.Font = new Font("Segoe UI Semibold", 13F, FontStyle.Bold);
            _lblUsersHeader.ForeColor = TextPrimary;
            _lblUsersHeader.AutoSize = true;
            _lblUsersHeader.Location = new Point(0, 8);

            FlowLayoutPanel btnBar = new FlowLayoutPanel();
            btnBar.Dock = DockStyle.Right;
            btnBar.AutoSize = true;
            btnBar.WrapContents = false;

            Button btnRefresh = CreateActionButton("🔄 Refresh", BtnNeutral, TextPrimary, 95);
            Button btnAddUser = CreateActionButton("＋ Add User", AccentGreen, Color.Black, 108);
            Button btnResetPw = CreateActionButton("🔑 Reset Password", BtnNeutral, TextPrimary, 140);
            _btnKickUser = CreateActionButton("⏏ Kick Devices", BtnNeutral, TextPrimary, 120);
            Button btnDeleteUser = CreateActionButton("🗑 Delete", AccentRed, Color.White, 92);

            btnRefresh.Margin = new Padding(0, 4, 6, 0);
            btnAddUser.Margin = new Padding(0, 4, 6, 0);
            btnResetPw.Margin = new Padding(0, 4, 6, 0);
            _btnKickUser.Margin = new Padding(0, 4, 6, 0);
            btnDeleteUser.Margin = new Padding(0, 4, 0, 0);

            btnRefresh.Click += delegate { RefreshUsersAsync(); };
            btnAddUser.Click += delegate { ShowAddUserDialog(); };
            btnResetPw.Click += delegate { ShowResetPasswordDialog(); };
            _btnKickUser.Click += delegate { KickSelectedUser(); };
            btnDeleteUser.Click += delegate { DeleteSelectedUser(); };

            btnBar.Controls.Add(btnRefresh);
            btnBar.Controls.Add(btnAddUser);
            btnBar.Controls.Add(btnResetPw);
            btnBar.Controls.Add(_btnKickUser);
            btnBar.Controls.Add(btnDeleteUser);

            headerBar.Controls.Add(btnBar);
            headerBar.Controls.Add(_lblUsersHeader);

            // Users Grid
            _gridUsers = new DataGridView();
            _gridUsers.Dock = DockStyle.Fill;
            _gridUsers.BackgroundColor = BgCard;
            _gridUsers.BorderStyle = BorderStyle.FixedSingle;
            _gridUsers.GridColor = BorderSubtle;
            _gridUsers.EnableHeadersVisualStyles = false;
            _gridUsers.AllowUserToAddRows = false;
            _gridUsers.AllowUserToDeleteRows = false;
            _gridUsers.ReadOnly = true;
            _gridUsers.MultiSelect = false;
            _gridUsers.RowHeadersVisible = false;
            _gridUsers.SelectionMode = DataGridViewSelectionMode.FullRowSelect;
            _gridUsers.AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill;
            _gridUsers.RowTemplate.Height = 32;

            _gridUsers.ColumnHeadersDefaultCellStyle.BackColor = BgSidebar;
            _gridUsers.ColumnHeadersDefaultCellStyle.ForeColor = TextMuted;
            _gridUsers.ColumnHeadersDefaultCellStyle.Font = new Font("Segoe UI Semibold", 8.8F);
            _gridUsers.ColumnHeadersHeight = 34;

            _gridUsers.DefaultCellStyle.BackColor = BgCard;
            _gridUsers.DefaultCellStyle.ForeColor = TextPrimary;
            _gridUsers.DefaultCellStyle.SelectionBackColor = Color.FromArgb(65, 32, 44);
            _gridUsers.DefaultCellStyle.SelectionForeColor = Color.White;
            _gridUsers.DefaultCellStyle.Font = new Font("Segoe UI", 9.2F);

            _gridUsers.Columns.Add("Id", "ID");
            _gridUsers.Columns.Add("Username", "Username");
            _gridUsers.Columns.Add("Online", "Live Status");
            _gridUsers.Columns.Add("Synced", "Synced");
            _gridUsers.Columns.Add("Favorites", "Favorites");
            _gridUsers.Columns.Add("Playlists", "Playlists");
            _gridUsers.Columns.Add("Created", "Created At");

            _gridUsers.Columns["Id"].FillWeight = 35;
            _gridUsers.Columns["Username"].FillWeight = 110;
            _gridUsers.Columns["Online"].FillWeight = 90;
            _gridUsers.Columns["Synced"].FillWeight = 60;
            _gridUsers.Columns["Favorites"].FillWeight = 60;
            _gridUsers.Columns["Playlists"].FillWeight = 60;
            _gridUsers.Columns["Created"].FillWeight = 115;

            _gridUsers.SelectionChanged += delegate { RenderSelectedUserDetails(); };

            // Bottom User Details Box
            Panel detailsWrap = new Panel();
            detailsWrap.Dock = DockStyle.Bottom;
            detailsWrap.Height = 195;
            detailsWrap.Padding = new Padding(0, 12, 0, 0);

            Label lblDet = new Label();
            lblDet.Text = "SELECTED USER — CONNECTED DEVICES & SAVED SPEAKER CALIBRATIONS";
            lblDet.Font = new Font("Segoe UI Semibold", 8F);
            lblDet.ForeColor = TextMuted;
            lblDet.Dock = DockStyle.Top;
            lblDet.Height = 22;

            _txtUserDetails = new RichTextBox();
            _txtUserDetails.Dock = DockStyle.Fill;
            _txtUserDetails.BackColor = Color.FromArgb(14, 17, 24);
            _txtUserDetails.ForeColor = TextPrimary;
            _txtUserDetails.BorderStyle = BorderStyle.FixedSingle;
            _txtUserDetails.Font = new Font("Consolas", 9.2F);
            _txtUserDetails.ReadOnly = true;

            detailsWrap.Controls.Add(_txtUserDetails);
            detailsWrap.Controls.Add(lblDet);

            Panel gap = new Panel();
            gap.Dock = DockStyle.Top;
            gap.Height = 10;

            page.Controls.Add(_gridUsers);
            page.Controls.Add(gap);
            page.Controls.Add(headerBar);
            page.Controls.Add(detailsWrap);

            return page;
        }

        private void SwitchPage(string name)
        {
            _pageDashboard.Visible = (name == "dashboard");
            _pageSettings.Visible = (name == "settings");
            _pageUsers.Visible = (name == "users");

            StyleNavBtn(_navDashboardBtn, name == "dashboard");
            StyleNavBtn(_navSettingsBtn, name == "settings");
            StyleNavBtn(_navUsersBtn, name == "users");
        }

        private void StyleNavBtn(Button btn, bool active)
        {
            btn.BackColor = active ? Color.FromArgb(42, 24, 34) : Color.Transparent;
            btn.ForeColor = active ? TextPrimary : TextMuted;
        }

        private void PopulateHostChoices()
        {
            _cmbHost.Items.Clear();
            _cmbHost.Items.Add("0.0.0.0");
            _cmbHost.Items.Add("127.0.0.1");
            foreach (string ip in GetLanIps())
            {
                if (!_cmbHost.Items.Contains(ip)) _cmbHost.Items.Add(ip);
            }
        }

        private List<string> GetLanIps()
        {
            List<string> ips = new List<string>();
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    foreach (UnicastIPAddressInformation addr in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (addr.Address.AddressFamily == AddressFamily.InterNetwork &&
                            !IPAddress.IsLoopback(addr.Address))
                        {
                            string s = addr.Address.ToString();
                            if (!s.StartsWith("169.254.")) ips.Add(s);
                        }
                    }
                }
            }
            catch { }
            return ips;
        }

        private void LoadConfigFromDisk()
        {
            _config = new ServerConfigModel();
            if (File.Exists(_configPath))
            {
                try
                {
                    string raw = File.ReadAllText(_configPath, Encoding.UTF8);
                    Dictionary<string, object> map = _json.Deserialize<Dictionary<string, object>>(raw);
                    if (map != null)
                    {
                        if (map.ContainsKey("host") && map["host"] != null) _config.host = map["host"].ToString();
                        if (map.ContainsKey("port") && map["port"] != null) _config.port = Convert.ToInt32(map["port"]);
                        if (map.ContainsKey("https") && map["https"] != null) _config.https = Convert.ToBoolean(map["https"]);
                        if (map.ContainsKey("musicDir") && map["musicDir"] != null) _config.musicDir = map["musicDir"].ToString();
                        if (map.ContainsKey("inviteCode") && map["inviteCode"] != null) _config.inviteCode = map["inviteCode"].ToString();
                        if (map.ContainsKey("autoOpenBrowser") && map["autoOpenBrowser"] != null) _config.autoOpenBrowser = Convert.ToBoolean(map["autoOpenBrowser"]);
                        if (map.ContainsKey("corsOrigins") && map["corsOrigins"] != null) _config.corsOrigins = map["corsOrigins"].ToString();
                        if (map.ContainsKey("sessionSecret") && map["sessionSecret"] != null) _config.sessionSecret = map["sessionSecret"].ToString();
                    }
                }
                catch (Exception ex)
                {
                    AppendLog("[Panel] Warning: could not parse server.config.json: " + ex.Message);
                }
            }

            if (string.IsNullOrWhiteSpace(_config.inviteCode)) _config.inviteCode = GenerateRandomHex(12);
            if (string.IsNullOrWhiteSpace(_config.sessionSecret)) _config.sessionSecret = GenerateRandomHex(32);
            SaveConfigToDisk();
        }

        private void SaveConfigToDisk()
        {
            Dictionary<string, object> map = new Dictionary<string, object>();
            map["host"] = _config.host;
            map["port"] = _config.port;
            map["https"] = _config.https;
            map["musicDir"] = _config.musicDir;
            map["inviteCode"] = _config.inviteCode;
            map["autoOpenBrowser"] = _config.autoOpenBrowser;
            map["corsOrigins"] = _config.corsOrigins;
            map["sessionSecret"] = _config.sessionSecret;

            string jsonText = FormatPrettyJson(_json.Serialize(map));
            File.WriteAllText(_configPath, jsonText, new UTF8Encoding(false));
        }

        private void PopulateSettingsControls()
        {
            if (!_cmbHost.Items.Contains(_config.host)) _cmbHost.Items.Add(_config.host);
            _cmbHost.Text = _config.host;
            _numPort.Value = Math.Max(1, Math.Min(65535, _config.port));
            _chkHttps.Checked = _config.https;
            _txtMusicDir.Text = _config.musicDir;
            _txtInviteCode.Text = _config.inviteCode;
            _txtCors.Text = _config.corsOrigins;
            _chkAutoOpen.Checked = _config.autoOpenBrowser;
            _txtDashInvite.Text = _config.inviteCode;
        }

        private bool SaveSettingsFromUi()
        {
            string host = (_cmbHost.Text ?? "").Trim();
            if (string.IsNullOrEmpty(host)) host = "0.0.0.0";
            string musicDir = (_txtMusicDir.Text ?? "").Trim();
            if (string.IsNullOrEmpty(musicDir)) musicDir = "music";
            string invite = (_txtInviteCode.Text ?? "").Trim();
            if (string.IsNullOrEmpty(invite)) invite = GenerateRandomHex(12);

            _config.host = host;
            _config.port = (int)_numPort.Value;
            _config.https = _chkHttps.Checked;
            _config.musicDir = musicDir;
            _config.inviteCode = invite;
            _config.corsOrigins = (_txtCors.Text ?? "").Trim();
            _config.autoOpenBrowser = _chkAutoOpen.Checked;

            try
            {
                SaveConfigToDisk();
                _txtInviteCode.Text = _config.inviteCode;
                _txtDashInvite.Text = _config.inviteCode;
                RefreshDashboardUrls();
                AppendLog("[Panel] Saved server configuration to server.config.json.");
                return true;
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Failed to save configuration: " + ex.Message, "Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }
        }

        private string GetTargetConnectHost()
        {
            string h = IsServerRunning() ? _activeHost : _config.host;
            if (string.IsNullOrWhiteSpace(h) || h == "0.0.0.0" || h == "::")
            {
                return "127.0.0.1";
            }
            return h;
        }

        private void RefreshDashboardUrls()
        {
            string proto = IsServerRunning() ? _activeProtocol : (_config.https ? "https" : "http");
            int port = IsServerRunning() ? _activePort : _config.port;
            string boundHost = IsServerRunning() ? _activeHost : _config.host;

            _cmbLanUrls.Items.Clear();
            if (!string.IsNullOrWhiteSpace(boundHost) && boundHost != "0.0.0.0" && boundHost != "::")
            {
                _cmbLanUrls.Items.Add(string.Format("{0}://{1}:{2}/", proto, boundHost, port));
            }
            else
            {
                List<string> lanIps = GetLanIps();
                foreach (string ip in lanIps)
                {
                    _cmbLanUrls.Items.Add(string.Format("{0}://{1}:{2}/", proto, ip, port));
                }
                _cmbLanUrls.Items.Add(string.Format("{0}://127.0.0.1:{1}/", proto, port));
            }
            if (_cmbLanUrls.Items.Count > 0) _cmbLanUrls.SelectedIndex = 0;

            _tileEndpointVal.Text = string.Format("{0} :{1}", proto.ToUpperInvariant(), port);
            _tileEndpointSub.Text = "Bind " + boundHost;
        }

        private bool IsServerRunning()
        {
            return _serverProc != null && !_serverProc.HasExited;
        }

        private void UpdateServerControlStates(bool running)
        {
            _btnStart.Enabled = !running;
            _btnStop.Enabled = running;
            _btnRestart.Enabled = running;
            _btnOpenBrowser.Enabled = running;
            _btnRescan.Enabled = running;
            _btnKickUser.Enabled = running;

            _headerStatusDot.ForeColor = running ? AccentGreen : TextMuted;
            _headerStatusText.Text = running ? "Server Running" : "Server Stopped";
            _headerUrlLabel.Text = running
                ? string.Format("{0}://{1}:{2}/", _activeProtocol, GetTargetConnectHost(), _activePort)
                : "";

            _tileStateVal.Text = running ? "RUNNING" : "STOPPED";
            _tileStateVal.ForeColor = running ? AccentGreen : TextMuted;
            if (!running)
            {
                _tileStateSub.Text = "Click Start Server";
                _tileSongsVal.Text = "--";
                _tileUsersVal.Text = string.Format("{0} Users", _users.Count);
            }
            RefreshDashboardUrls();
        }

        private void StartServer()
        {
            if (IsServerRunning()) return;

            string serverJs = Path.Combine(_appRoot, "server.js");
            if (!File.Exists(serverJs))
            {
                MessageBox.Show(this, "Could not find server.js in:\n" + _appRoot, "Missing server.js", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            LoadConfigFromDisk();
            PopulateSettingsControls();

            _adminToken = GenerateRandomHex(24);
            _activeProtocol = _config.https ? "https" : "http";
            _activeHost = string.IsNullOrWhiteSpace(_config.host) ? "0.0.0.0" : _config.host;
            _activePort = _config.port;
            _isStopping = false;

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "node";
            psi.Arguments = "server.js";
            psi.WorkingDirectory = _appRoot;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.EnvironmentVariables["MUSIC_PLAYER_ADMIN_TOKEN"] = _adminToken;

            try
            {
                _serverProc = new Process();
                _serverProc.StartInfo = psi;
                _serverProc.EnableRaisingEvents = true;
                _serverProc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) AppendLog(e.Data);
                };
                _serverProc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) AppendLog("[ERR] " + e.Data);
                };
                _serverProc.Exited += delegate
                {
                    SafeUi(delegate
                    {
                        AppendLog(_isStopping ? "[Panel] Server stopped cleanly." : "[Panel] Server process exited.");
                        _serverProc = null;
                        UpdateServerControlStates(false);
                        RefreshUsersAsync();
                    });
                };

                _serverProc.Start();
                _serverProc.BeginOutputReadLine();
                _serverProc.BeginErrorReadLine();

                AppendLog(string.Format("[Panel] Starting server on {0}://{1}:{2} ...", _activeProtocol, _config.host, _activePort));
                UpdateServerControlStates(true);
            }
            catch (Exception ex)
            {
                _serverProc = null;
                UpdateServerControlStates(false);
                MessageBox.Show(this, "Failed to launch Node.js:\n" + ex.Message + "\n\nMake sure Node.js is installed and in PATH.", "Launch Failed", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void StopServerAsync(Action onStopped)
        {
            if (!IsServerRunning())
            {
                if (onStopped != null) onStopped();
                return;
            }

            _isStopping = true;
            Process proc = _serverProc;
            string proto = _activeProtocol;
            int port = _activePort;
            string token = _adminToken;

            AppendLog("[Panel] Stopping server...");
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    AdminHttpRequest(proto, port, token, "POST", "/admin/api/shutdown", null);
                }
                catch { }

                try
                {
                    if (proc != null && !proc.HasExited)
                    {
                        if (!proc.WaitForExit(2000))
                        {
                            proc.Kill();
                            proc.WaitForExit(2000);
                        }
                    }
                }
                catch { }

                SafeUi(delegate
                {
                    _serverProc = null;
                    UpdateServerControlStates(false);
                    if (onStopped != null) onStopped();
                });
            });
        }

        private void RestartServer()
        {
            if (IsServerRunning())
            {
                StopServerAsync(delegate { StartServer(); });
            }
            else
            {
                StartServer();
            }
        }

        private void OpenPlayerInBrowser()
        {
            string url = string.Format("{0}://{1}:{2}/", _activeProtocol, GetTargetConnectHost(), _activePort);
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Could not open browser: " + ex.Message);
            }
        }

        private void RescanLibraryAsync()
        {
            if (!IsServerRunning()) return;
            string proto = _activeProtocol;
            int port = _activePort;
            string token = _adminToken;
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    string raw = AdminHttpRequest(proto, port, token, "POST", "/admin/api/rescan", "{}");
                    Dictionary<string, object> res = _json.Deserialize<Dictionary<string, object>>(raw);
                    SafeUi(delegate
                    {
                        if (res != null && res.ContainsKey("totalSongs"))
                        {
                            _tileSongsVal.Text = res["totalSongs"].ToString() + " Songs";
                        }
                    });
                }
                catch (Exception ex)
                {
                    AppendLog("[Panel] Rescan error: " + ex.Message);
                }
            });
        }

        private void RegenerateInviteCode()
        {
            string nextCode = GenerateRandomHex(12);
            if (IsServerRunning())
            {
                string proto = _activeProtocol;
                int port = _activePort;
                string token = _adminToken;
                ThreadPool.QueueUserWorkItem(delegate
                {
                    try
                    {
                        string body = _json.Serialize(new Dictionary<string, object> { { "inviteCode", nextCode } });
                        AdminHttpRequest(proto, port, token, "POST", "/admin/api/invite-code", body);
                        SafeUi(delegate
                        {
                            _config.inviteCode = nextCode;
                            _txtDashInvite.Text = nextCode;
                            _txtInviteCode.Text = nextCode;
                            AppendLog("[Panel] Regenerated live invite code.");
                        });
                    }
                    catch (Exception ex)
                    {
                        AppendLog("[Panel] Failed to update invite code: " + ex.Message);
                    }
                });
            }
            else
            {
                _config.inviteCode = nextCode;
                SaveConfigToDisk();
                _txtDashInvite.Text = nextCode;
                _txtInviteCode.Text = nextCode;
                AppendLog("[Panel] Regenerated invite code and saved to server.config.json.");
            }
        }

        private void OnPollTimerTick(object sender, EventArgs e)
        {
            if (!IsServerRunning() || _pollBusy) return;
            _pollBusy = true;

            string proto = _activeProtocol;
            int port = _activePort;
            string token = _adminToken;

            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    string statusRaw = AdminHttpRequest(proto, port, token, "GET", "/admin/api/status", null);
                    Dictionary<string, object> st = _json.Deserialize<Dictionary<string, object>>(statusRaw);
                    string usersRaw = AdminHttpRequest(proto, port, token, "GET", "/admin/api/users", null);
                    List<UserRowModel> parsedUsers = ParseUsersJson(usersRaw);

                    SafeUi(delegate
                    {
                        if (st != null)
                        {
                            int uptime = st.ContainsKey("uptimeSec") ? Convert.ToInt32(st["uptimeSec"]) : 0;
                            _tileStateSub.Text = "Uptime " + FormatUptime(uptime);
                            if (st.ContainsKey("totalSongs")) _tileSongsVal.Text = st["totalSongs"].ToString() + " Songs";
                            int totalU = st.ContainsKey("totalUsers") ? Convert.ToInt32(st["totalUsers"]) : parsedUsers.Count;
                            int onlineD = st.ContainsKey("onlineDevices") ? Convert.ToInt32(st["onlineDevices"]) : 0;
                            int syncedD = st.ContainsKey("syncedDevices") ? Convert.ToInt32(st["syncedDevices"]) : 0;
                            _tileUsersVal.Text = string.Format("{0} Users · {1} On · {2} Sync", totalU, onlineD, syncedD);
                            if (st.ContainsKey("inviteCode") && st["inviteCode"] != null)
                            {
                                _txtDashInvite.Text = st["inviteCode"].ToString();
                            }
                        }
                        UpdateUsersGrid(parsedUsers);
                    });
                }
                catch
                {
                    // Server may still be starting up
                }
                finally
                {
                    _pollBusy = false;
                }
            });
        }

        private void RefreshUsersAsync()
        {
            bool running = IsServerRunning();
            string proto = _activeProtocol;
            int port = _activePort;
            string token = _adminToken;

            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    string raw;
                    if (running)
                    {
                        raw = AdminHttpRequest(proto, port, token, "GET", "/admin/api/users", null);
                    }
                    else
                    {
                        raw = RunAdminCli(new Dictionary<string, object> { { "action", "list-users" } });
                    }
                    List<UserRowModel> parsed = ParseUsersJson(raw);
                    SafeUi(delegate
                    {
                        UpdateUsersGrid(parsed);
                        if (!IsServerRunning())
                        {
                            _tileUsersVal.Text = string.Format("{0} Users (Offline)", parsed.Count);
                        }
                    });
                }
                catch (Exception ex)
                {
                    AppendLog("[Panel] User refresh error: " + ex.Message);
                }
            });
        }

        private List<UserRowModel> ParseUsersJson(string raw)
        {
            List<UserRowModel> list = new List<UserRowModel>();
            if (string.IsNullOrWhiteSpace(raw)) return list;
            Dictionary<string, object> root = _json.Deserialize<Dictionary<string, object>>(raw);
            if (root == null || !root.ContainsKey("users")) return list;
            ArrayList arr = root["users"] as ArrayList;
            if (arr == null) return list;

            foreach (object item in arr)
            {
                Dictionary<string, object> u = item as Dictionary<string, object>;
                if (u == null) continue;
                UserRowModel row = new UserRowModel();
                row.Id = Convert.ToInt32(u["id"]);
                row.Username = u.ContainsKey("username") && u["username"] != null ? u["username"].ToString() : "";
                row.CreatedAt = u.ContainsKey("createdAt") && u["createdAt"] != null ? u["createdAt"].ToString() : "";
                row.FavoritesCount = u.ContainsKey("favoritesCount") ? Convert.ToInt32(u["favoritesCount"]) : 0;
                row.PlaylistsCount = u.ContainsKey("playlistsCount") ? Convert.ToInt32(u["playlistsCount"]) : 0;
                row.OnlineCount = u.ContainsKey("onlineCount") ? Convert.ToInt32(u["onlineCount"]) : 0;
                row.SyncedCount = u.ContainsKey("syncedCount") ? Convert.ToInt32(u["syncedCount"]) : 0;

                ArrayList devs = u.ContainsKey("onlineDevices") ? u["onlineDevices"] as ArrayList : null;
                if (devs != null)
                {
                    foreach (object d in devs)
                    {
                        Dictionary<string, object> dm = d as Dictionary<string, object>;
                        if (dm != null) row.OnlineDevices.Add(dm);
                    }
                }

                ArrayList cals = u.ContainsKey("savedCalibrations") ? u["savedCalibrations"] as ArrayList : null;
                if (cals != null)
                {
                    foreach (object c in cals)
                    {
                        Dictionary<string, object> cm = c as Dictionary<string, object>;
                        if (cm != null) row.SavedCalibrations.Add(cm);
                    }
                }
                list.Add(row);
            }
            return list;
        }

        private void UpdateUsersGrid(List<UserRowModel> users)
        {
            int selectedId = GetSelectedUserId();
            _users = users;
            _lblUsersHeader.Text = string.Format("Registered Users ({0})", users.Count);

            _gridUsers.Rows.Clear();
            int restoreIdx = -1;
            for (int i = 0; i < users.Count; i++)
            {
                UserRowModel u = users[i];
                string onlineText = u.OnlineCount > 0
                    ? string.Format("● Online ({0})", u.OnlineCount)
                    : "Offline";
                int idx = _gridUsers.Rows.Add(
                    u.Id,
                    u.Username,
                    onlineText,
                    u.SyncedCount > 0 ? u.SyncedCount + " synced" : "-",
                    u.FavoritesCount,
                    u.PlaylistsCount,
                    u.CreatedAt
                );
                if (u.OnlineCount > 0)
                {
                    _gridUsers.Rows[idx].Cells["Online"].Style.ForeColor = AccentGreen;
                }
                if (u.Id == selectedId) restoreIdx = idx;
            }

            if (restoreIdx >= 0 && restoreIdx < _gridUsers.Rows.Count)
            {
                _gridUsers.Rows[restoreIdx].Selected = true;
            }
            else if (_gridUsers.Rows.Count > 0)
            {
                _gridUsers.Rows[0].Selected = true;
            }

            RenderSelectedUserDetails();
        }

        private int GetSelectedUserId()
        {
            if (_gridUsers.SelectedRows.Count == 0) return -1;
            object val = _gridUsers.SelectedRows[0].Cells["Id"].Value;
            return val != null ? Convert.ToInt32(val) : -1;
        }

        private UserRowModel GetSelectedUser()
        {
            int id = GetSelectedUserId();
            foreach (UserRowModel u in _users)
            {
                if (u.Id == id) return u;
            }
            return null;
        }

        private void RenderSelectedUserDetails()
        {
            UserRowModel u = GetSelectedUser();
            if (u == null)
            {
                _txtUserDetails.Text = "Select a user above to inspect connected devices and saved speaker calibrations.";
                return;
            }

            StringBuilder sb = new StringBuilder();
            sb.AppendFormat("User: {0} (ID #{1})  |  Favorites: {2}  |  Playlists: {3}\r\n",
                u.Username, u.Id, u.FavoritesCount, u.PlaylistsCount);
            sb.AppendLine("--------------------------------------------------------------------------------");

            sb.AppendFormat("ONLINE DEVICES ({0}):\r\n", u.OnlineDevices.Count);
            if (u.OnlineDevices.Count == 0)
            {
                sb.AppendLine("  (No active WebSocket sync devices connected right now)");
            }
            else
            {
                foreach (Dictionary<string, object> d in u.OnlineDevices)
                {
                    string name = GetStr(d, "name", "Device");
                    string plat = GetStr(d, "platform", "?");
                    string browser = GetStr(d, "browser", "?");
                    bool joined = GetBool(d, "joinedSync");
                    string loadSt = GetStr(d, "loadStatus", "idle");
                    string rtt = GetStr(d, "rttMs", "0");
                    string delay = GetStr(d, "totalDelayMs", "0");
                    sb.AppendFormat("  • {0} [{1}/{2}]  |  {3}  |  Song: {4}  |  RTT: {5}ms  |  Delay: {6}ms\r\n",
                        name, plat, browser, joined ? "SYNCED" : "Solo", loadSt, rtt, delay);
                }
            }

            sb.AppendLine();
            sb.AppendFormat("SAVED SPEAKER CALIBRATIONS ({0}):\r\n", u.SavedCalibrations.Count);
            if (u.SavedCalibrations.Count == 0)
            {
                sb.AppendLine("  (No saved calibrations yet)");
            }
            else
            {
                foreach (Dictionary<string, object> c in u.SavedCalibrations)
                {
                    string dName = GetStr(c, "device_name", GetStr(c, "device_id", "Device"));
                    string autoD = GetStr(c, "auto_delay_ms", "0");
                    string manD = GetStr(c, "manual_delay_ms", "0");
                    string gain = GetStr(c, "gain", "1");
                    string ch = GetStr(c, "channel_mode", "stereo");
                    sb.AppendFormat("  • {0}  |  Auto: +{1}ms  Manual: {2}ms  |  Gain: {3}  |  Channel: {4}\r\n",
                        dName, autoD, manD, gain, ch);
                }
            }

            _txtUserDetails.Text = sb.ToString();
        }

        private void ShowAddUserDialog()
        {
            using (Form dlg = CreateModalDialog("Create New User", 380, 235))
            {
                Label l1 = new Label { Text = "Username (3-32 chars):", ForeColor = TextMuted, Location = new Point(20, 20), AutoSize = true };
                TextBox txtUser = new TextBox { BackColor = BgInput, ForeColor = TextPrimary, BorderStyle = BorderStyle.FixedSingle, Location = new Point(20, 42), Size = new Size(320, 26) };

                Label l2 = new Label { Text = "Password (min 8 chars):", ForeColor = TextMuted, Location = new Point(20, 80), AutoSize = true };
                TextBox txtPass = new TextBox { BackColor = BgInput, ForeColor = TextPrimary, BorderStyle = BorderStyle.FixedSingle, UseSystemPasswordChar = true, Location = new Point(20, 102), Size = new Size(320, 26) };

                Button btnOk = CreateActionButton("Create User", AccentGreen, Color.Black, 120);
                btnOk.Location = new Point(120, 148);
                Button btnCancel = CreateActionButton("Cancel", BtnNeutral, TextPrimary, 90);
                btnCancel.Location = new Point(250, 148);
                btnCancel.DialogResult = DialogResult.Cancel;

                btnOk.Click += delegate
                {
                    string u = (txtUser.Text ?? "").Trim();
                    string p = txtPass.Text ?? "";
                    if (u.Length < 3 || u.Length > 32)
                    {
                        MessageBox.Show(dlg, "Username must be 3-32 characters.", "Validation", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        return;
                    }
                    if (p.Length < 8)
                    {
                        MessageBox.Show(dlg, "Password must be at least 8 characters.", "Validation", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        return;
                    }
                    dlg.DialogResult = DialogResult.OK;
                    dlg.Close();
                };

                dlg.Controls.AddRange(new Control[] { l1, txtUser, l2, txtPass, btnOk, btnCancel });
                dlg.AcceptButton = btnOk;
                dlg.CancelButton = btnCancel;

                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    string username = txtUser.Text.Trim();
                    string password = txtPass.Text;
                    ExecuteUserMutation(
                        "POST",
                        "/admin/api/users",
                        new Dictionary<string, object> { { "action", "create-user" }, { "username", username }, { "password", password } },
                        "Created user \"" + username + "\"."
                    );
                }
            }
        }

        private void ShowResetPasswordDialog()
        {
            UserRowModel u = GetSelectedUser();
            if (u == null)
            {
                MessageBox.Show(this, "Select a user first.", "Reset Password", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            using (Form dlg = CreateModalDialog("Reset Password — " + u.Username, 380, 185))
            {
                Label l1 = new Label { Text = "New Password (min 8 chars):", ForeColor = TextMuted, Location = new Point(20, 22), AutoSize = true };
                TextBox txtPass = new TextBox { BackColor = BgInput, ForeColor = TextPrimary, BorderStyle = BorderStyle.FixedSingle, UseSystemPasswordChar = true, Location = new Point(20, 46), Size = new Size(320, 26) };

                Button btnOk = CreateActionButton("Reset Password", AccentRed, Color.White, 130);
                btnOk.Location = new Point(110, 96);
                Button btnCancel = CreateActionButton("Cancel", BtnNeutral, TextPrimary, 90);
                btnCancel.Location = new Point(250, 96);
                btnCancel.DialogResult = DialogResult.Cancel;

                btnOk.Click += delegate
                {
                    if ((txtPass.Text ?? "").Length < 8)
                    {
                        MessageBox.Show(dlg, "Password must be at least 8 characters.", "Validation", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        return;
                    }
                    dlg.DialogResult = DialogResult.OK;
                    dlg.Close();
                };

                dlg.Controls.AddRange(new Control[] { l1, txtPass, btnOk, btnCancel });
                dlg.AcceptButton = btnOk;
                dlg.CancelButton = btnCancel;

                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    string newPw = txtPass.Text;
                    ExecuteUserMutation(
                        "POST",
                        string.Format("/admin/api/users/{0}/password", u.Id),
                        new Dictionary<string, object> { { "action", "reset-password" }, { "id", u.Id }, { "password", newPw } },
                        "Reset password for \"" + u.Username + "\"."
                    );
                }
            }
        }

        private void KickSelectedUser()
        {
            UserRowModel u = GetSelectedUser();
            if (u == null || !IsServerRunning()) return;
            ExecuteUserMutation(
                "POST",
                string.Format("/admin/api/users/{0}/kick", u.Id),
                null,
                "Disconnected active devices for \"" + u.Username + "\"."
            );
        }

        private void DeleteSelectedUser()
        {
            UserRowModel u = GetSelectedUser();
            if (u == null)
            {
                MessageBox.Show(this, "Select a user first.", "Delete User", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            if (MessageBox.Show(this,
                string.Format("Permanently delete user \"{0}\" and all of their favorites, playlists, and saved calibrations?", u.Username),
                "Confirm Delete", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
            {
                return;
            }

            ExecuteUserMutation(
                "DELETE",
                string.Format("/admin/api/users/{0}", u.Id),
                new Dictionary<string, object> { { "action", "delete-user" }, { "id", u.Id } },
                "Deleted user \"" + u.Username + "\"."
            );
        }

        private void ExecuteUserMutation(string method, string apiPath, Dictionary<string, object> payload, string successLog)
        {
            bool running = IsServerRunning();
            string proto = _activeProtocol;
            int port = _activePort;
            string token = _adminToken;

            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    if (running)
                    {
                        string body = payload != null ? _json.Serialize(payload) : "{}";
                        AdminHttpRequest(proto, port, token, method, apiPath, body);
                    }
                    else if (payload != null)
                    {
                        string resRaw = RunAdminCli(payload);
                        Dictionary<string, object> parsed = _json.Deserialize<Dictionary<string, object>>(resRaw);
                        if (parsed != null && parsed.ContainsKey("ok") && !Convert.ToBoolean(parsed["ok"]))
                        {
                            throw new Exception(GetStr(parsed, "error", "Operation failed."));
                        }
                    }

                    SafeUi(delegate
                    {
                        AppendLog("[Panel] " + successLog);
                        RefreshUsersAsync();
                    });
                }
                catch (Exception ex)
                {
                    SafeUi(delegate
                    {
                        MessageBox.Show(this, ex.Message, "User Management Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    });
                }
            });
        }

        private Form CreateModalDialog(string title, int w, int h)
        {
            Form f = new Form();
            f.Text = title;
            f.Size = new Size(w, h);
            f.FormBorderStyle = FormBorderStyle.FixedDialog;
            f.MaximizeBox = false;
            f.MinimizeBox = false;
            f.StartPosition = FormStartPosition.CenterParent;
            f.BackColor = BgCard;
            f.ForeColor = TextPrimary;
            f.Font = Font;
            return f;
        }

        private string AdminHttpRequest(string proto, int port, string token, string method, string path, string jsonBody)
        {
            string targetHost = GetTargetConnectHost();
            string url = string.Format("{0}://{1}:{2}{3}", proto, targetHost, port, path);
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = method;
            req.Timeout = 5000;
            req.Headers["X-Admin-Token"] = token;

            if (jsonBody != null && (method == "POST" || method == "PUT" || method == "PATCH"))
            {
                byte[] bytes = Encoding.UTF8.GetBytes(jsonBody);
                req.ContentType = "application/json; charset=utf-8";
                req.ContentLength = bytes.Length;
                using (Stream st = req.GetRequestStream())
                {
                    st.Write(bytes, 0, bytes.Length);
                }
            }

            try
            {
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    return sr.ReadToEnd();
                }
            }
            catch (WebException wex)
            {
                if (wex.Response != null)
                {
                    using (StreamReader sr = new StreamReader(wex.Response.GetResponseStream(), Encoding.UTF8))
                    {
                        string errBody = sr.ReadToEnd();
                        try
                        {
                            Dictionary<string, object> m = _json.Deserialize<Dictionary<string, object>>(errBody);
                            if (m != null && m.ContainsKey("error"))
                            {
                                throw new Exception(m["error"].ToString());
                            }
                        }
                        catch (Exception inner)
                        {
                            if (!(inner is ArgumentException) && !(inner is InvalidOperationException)) throw;
                        }
                        throw new Exception(errBody);
                    }
                }
                throw;
            }
        }

        private string RunAdminCli(Dictionary<string, object> payload)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "node";
            psi.Arguments = "sync/adminCli.js";
            psi.WorkingDirectory = _appRoot;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardInput = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;

            using (Process p = Process.Start(psi))
            {
                string inputJson = _json.Serialize(payload);
                using (StreamWriter sw = new StreamWriter(p.StandardInput.BaseStream, new UTF8Encoding(false)))
                {
                    sw.Write(inputJson);
                }
                string output = p.StandardOutput.ReadToEnd();
                string err = p.StandardError.ReadToEnd();
                p.WaitForExit(8000);
                if (string.IsNullOrWhiteSpace(output) && !string.IsNullOrWhiteSpace(err))
                {
                    throw new Exception(err.Trim());
                }
                return output;
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (IsServerRunning())
            {
                DialogResult res = MessageBox.Show(
                    this,
                    "The Music Player server is currently running.\nStop the server and exit the panel?",
                    "Stop Server & Exit",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question
                );
                if (res != DialogResult.Yes)
                {
                    e.Cancel = true;
                    return;
                }

                _isStopping = true;
                try
                {
                    AdminHttpRequest(_activeProtocol, _activePort, _adminToken, "POST", "/admin/api/shutdown", "{}");
                }
                catch { }
                try
                {
                    if (_serverProc != null && !_serverProc.HasExited)
                    {
                        if (!_serverProc.WaitForExit(1500)) _serverProc.Kill();
                    }
                }
                catch { }
            }
        }

        private void AppendLog(string line)
        {
            SafeUi(delegate
            {
                if (_txtConsole.TextLength > 120000)
                {
                    _txtConsole.Clear();
                }
                string ts = DateTime.Now.ToString("HH:mm:ss");
                _txtConsole.AppendText(string.Format("[{0}] {1}\r\n", ts, line));
                _txtConsole.SelectionStart = _txtConsole.TextLength;
                _txtConsole.ScrollToCaret();
            });
        }

        private void SafeUi(Action action)
        {
            if (IsDisposed) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(action); } catch { }
            }
            else
            {
                action();
            }
        }

        private static string GenerateRandomHex(int numBytes)
        {
            byte[] buf = new byte[numBytes];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(buf);
            }
            StringBuilder sb = new StringBuilder(numBytes * 2);
            foreach (byte b in buf) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        private static string FormatUptime(int sec)
        {
            int h = sec / 3600;
            int m = (sec % 3600) / 60;
            int s = sec % 60;
            if (h > 0) return string.Format("{0}h {1:D2}m {2:D2}s", h, m, s);
            return string.Format("{0}m {1:D2}s", m, s);
        }

        private static string GetStr(Dictionary<string, object> d, string key, string def)
        {
            return d != null && d.ContainsKey(key) && d[key] != null ? d[key].ToString() : def;
        }

        private static bool GetBool(Dictionary<string, object> d, string key)
        {
            if (d == null || !d.ContainsKey(key) || d[key] == null) return false;
            try { return Convert.ToBoolean(d[key]); } catch { return false; }
        }

        private static string FormatPrettyJson(string json)
        {
            StringBuilder sb = new StringBuilder();
            bool inQuotes = false;
            int indent = 0;
            for (int i = 0; i < json.Length; i++)
            {
                char ch = json[i];
                if (ch == '"' && (i == 0 || json[i - 1] != '\\')) inQuotes = !inQuotes;
                if (!inQuotes)
                {
                    if (ch == '{' || ch == '[')
                    {
                        sb.Append(ch);
                        sb.Append("\r\n");
                        indent++;
                        sb.Append(new string(' ', indent * 2));
                    }
                    else if (ch == '}' || ch == ']')
                    {
                        sb.Append("\r\n");
                        indent = Math.Max(0, indent - 1);
                        sb.Append(new string(' ', indent * 2));
                        sb.Append(ch);
                    }
                    else if (ch == ',')
                    {
                        sb.Append(ch);
                        sb.Append("\r\n");
                        sb.Append(new string(' ', indent * 2));
                    }
                    else if (ch == ':')
                    {
                        sb.Append(": ");
                    }
                    else if (!char.IsWhiteSpace(ch))
                    {
                        sb.Append(ch);
                    }
                }
                else
                {
                    sb.Append(ch);
                }
            }
            return sb.ToString();
        }

        [STAThread]
        public static void Main()
        {
            try { NativeMethods.SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
