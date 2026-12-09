// Скелет нового отчёта (ADR-206). В теле — обязательные ключи и все необязательные секции
// верхнего уровня: параметры, наборы данных, соединения и стили объявлены пустыми, чтобы автор
// видел, где их заполнять. Значения по умолчанию — штатные (ширина на всё окно, автозагрузка),
// поэтому удалять ничего не нужно. Запросов и реальных параметров в скелете нет — их вписывает автор.

export function skeletonTemplate(id, title) {
  return {
    version: 2,
    id,
    title,
    description: '',
    pageWidth: 'full',
    params: [],
    datasets: {},
    connections: {},
    blocks: [{ type: 'text', text: title }],
    styles: {},
    public: false,
    accessRoles: [],
    autoLoad: true,
    folder: '',
    tags: [],
    refreshSeconds: 0,
    live: false
  }
}
