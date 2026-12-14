import Combine
import HealthKit
import SwiftUI

private extension Metric {
    var quantity: HKQuantityType {
        HKQuantityType(self == .steps ? .stepCount : .distanceWalkingRunning)
    }

    func read(from store: HKHealthStore, interval: DateInterval) async -> Reading {
        let range = HKQuery.predicateForSamples(withStart: interval.start, end: interval.end,
                                                options: [.strictStartDate, .strictEndDate])
        let query = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: quantity, predicate: range), options: .cumulativeSum
        )
        do {
            let sum = try await query.result(for: store)?.sumQuantity()
            return .total(sum?.doubleValue(for: self == .steps ? .count() : .meter()))
        } catch {
            return Reading.failure(error)
        }
    }
}

private extension Reading {
    static func failure(_ error: Error) -> Self {
        guard let health = error as? HKError else { return .failed }
        switch health.code {
        case .errorNoData: return .empty
        case .errorAuthorizationDenied, .errorAuthorizationNotDetermined, .errorHealthDataRestricted:
            return .restricted
        case .errorHealthDataUnavailable: return .unavailable
        default: return .failed
        }
    }

    func display(for metric: Metric) -> String {
        switch self {
        case .value(let amount):
            let locale = Locale(identifier: "pt_BR")
            if metric == .steps {
                return amount.formatted(.number.locale(locale).precision(.fractionLength(0)))
            }
            return (amount / 1000).formatted(.number.locale(locale).precision(.fractionLength(2))) + " km"
        case .empty: return "Sem registros hoje ou sem permissão de leitura."
        case .restricted: return "Leitura sem permissão ou restrita neste aparelho."
        case .unavailable: return "Saúde indisponível neste aparelho."
        case .failed: return "Não foi possível ler. Desbloqueie o aparelho e tente novamente."
        }
    }
}

struct ActivityView: View {
    @Environment(\.scenePhase) private var phase
    @State private var state = ActivityState()
    @State private var work: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Label("Só neste aparelho", systemImage: "lock.fill").font(.headline)
                    Text("Os dados pertencem a quem usa o app Saúde neste aparelho e podem ser de outra pessoa. O Shape não os salva nem envia para a conta de treino.")
                }

                if HKHealthStore.isHealthDataAvailable() {
                    Section {
                        ForEach(Metric.allCases) { metric in
                            Toggle(metric.rawValue, isOn: Binding(
                                get: { state.selected.contains(metric) },
                                set: { state.select(metric, enabled: $0) }
                            ))
                        }
                        .disabled(state.request != nil)
                        Button(state.period == nil ? "Ver atividade de hoje" : "Atualizar leitura",
                               action: reveal)
                            .disabled(state.selected.isEmpty || state.request != nil || phase != .active)
                    } header: {
                        Text("Escolha o que quer ler")
                    } footer: {
                        Text("A leitura começa ao tocar no botão. Você pode permitir cada item separadamente no Saúde.")
                    }

                    if state.request != nil {
                        ProgressView("Consultando o Saúde…")
                    }
                    if let period = state.period {
                        Section {
                            ForEach(Metric.allCases) { metric in
                                if let reading = state.readings[metric] {
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text(metric.rawValue).font(.headline)
                                        Text(reading.display(for: metric))
                                            .font(.title3).monospacedDigit().privacySensitive()
                                    }
                                    .accessibilityElement(children: .combine)
                                }
                            }
                            Button("Ocultar e limpar leitura", action: hide)
                        } header: {
                            Text("Hoje até \(period.end.formatted(date: .omitted, time: .shortened))")
                        } footer: {
                            Text("O Saúde protege sua escolha. Sem registros visíveis, o Shape não consegue saber se você negou o acesso.")
                        }
                    }
                } else {
                    ContentUnavailableView("Saúde indisponível", systemImage: "heart.slash",
                        description: Text("Este aparelho não oferece acesso ao Apple Saúde."))
                }
                Section("Como revisar ou revogar") {
                    Text("No app Saúde, toque na foto do perfil. Em Privacidade, abra Apps e Serviços, escolha Shape e desative os itens desejados.")
                    Text("Desmarcar um item aqui limpa a leitura, mas não altera as permissões do Saúde.")
                }
            }
            .navigationTitle("Atividade")
        }
        .onDisappear(perform: hide)
        .onChange(of: phase) { _, newPhase in
            if newPhase == .background { hide() }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
            hide()
        }
    }

    @MainActor
    private func reveal() {
        guard phase == .active, HKHealthStore.isHealthDataAvailable(), let id = state.begin() else { return }
        let selection = state.selected
        work = Task { @MainActor in
            let store = HKHealthStore()
            let types = Set<HKObjectType>(selection.map { $0.quantity })
            var values = [Metric: Reading]()
            do {
                try await store.requestAuthorization(toShare: [], read: types)
            } catch {
                for metric in selection { values[metric] = .failure(error) }
            }
            guard !Task.isCancelled, state.request == id else { return }
            let interval = ActivityState.today(now: Date(), calendar: .current)
            for metric in selection where values[metric] == nil {
                guard !Task.isCancelled, state.request == id else { return }
                values[metric] = await metric.read(from: store, interval: interval)
            }
            guard !Task.isCancelled, state.request == id else { return }
            state.finish(id, interval: interval, values: values)
            work = nil
        }
    }

    private func hide() {
        work?.cancel()
        work = nil
        state.hide()
    }
}
