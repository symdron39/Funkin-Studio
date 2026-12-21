/*
 * Contributors: Add a new object to the array to publish a new credit.
 * image: optional image URL or local file path relative to the repository root.
 * links: optional [{label: "GitHub", url: "https://github.com/..."}]
 * Avoid publishing private information without permission.
 */
export const CONTRIBUTORS = [
  {
    name: "symdron39",
    role: { ja: "メイン開発者", en: "Main Developer" },
    image: "./funkin-studio/images/sym-icon.png",
    description: {
      ja: "こんにちは！もしよければ、このツールの評価やバグ報告をGitHubに投稿していただけると嬉しいです！",
      en: "Hi! If you have a moment, please leave feedback or report any bugs on GitHub!"
    },
    links: [
      { label: "GitHub", url: "https://github.com/symdron39" },
      { label: "Youtube (JP)", url: "https://youtube.com/@Rei_Kirisaki"},
      { label: "Youtube (EN)", url: "https://youtube.com/@symdron39" }
    ]
  }
];
