import UIKit
import WorkbenchWords

@main
final class App: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let count = WordsKt.words(value: "one two  three")
        let result = FileManager.default.temporaryDirectory.appendingPathComponent("workbench-result.txt")
        do {
            try String(count).write(to: result, atomically: true, encoding: .utf8)
        } catch {
            NSLog("Could not report Kotlin iOS result: %@", error.localizedDescription)
            exit(1)
        }
        DispatchQueue.main.async { exit(count == 3 ? 0 : 1) }
        return true
    }
}
