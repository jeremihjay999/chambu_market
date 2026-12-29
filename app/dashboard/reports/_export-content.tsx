'use client'

import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  FileText,
  Download,
  BarChart3,
  PieChart,
  RefreshCw,
  CalendarClock,
  ArrowRight
} from 'lucide-react'
import { toast } from 'sonner'
import { PermissionGuard } from '@/components/auth/permission-guard'
import { Badge } from '@/components/ui/badge'
import Link from 'next/link'

interface Report {
  _id: string
  reportType: string
  title: string
  description?: string
  dateRange: {
    startDate: string
    endDate: string
  }
  data: {
    summary: any
    details: any[]
    charts?: any
  }
  generatedAt: string
  createdAt: string
}

export default function ReportsPage() {
  return (
    <PermissionGuard requiredPermission="pos.reports">
      <ReportsPageContent />
    </PermissionGuard>
  )
}

interface ReportType {
  value: string
  label: string
  description: string
}

function ReportsPageContent() {
  const [reports, setReports] = useState<Report[]>([])
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [selectedReport, setSelectedReport] = useState<Report | null>(null)
  const [availableReportTypes, setAvailableReportTypes] = useState<ReportType[]>([])
  const [enabledFeatures, setEnabledFeatures] = useState<Record<string, boolean>>({})

  // Form state
  const [reportType, setReportType] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')

  // Helper function to get payment method label with custom method names
  function payLabel(sale: any): string {
    const method = sale.paymentMethod || 'cash'
    
    // Check for custom payment method name
    if (method === 'custom' && sale.payments && sale.payments.length > 0) {
      const customPayment = sale.payments.find((p: any) => p.method === 'custom')
      if (customPayment?.customMethodName) {
        return customPayment.customMethodName
      }
    }
    
    // Check for bank provider name
    if (method === 'card' && sale.payments && sale.payments.length > 0) {
      const cardPayment = sale.payments.find((p: any) => p.method === 'card')
      if (cardPayment?.bankProviderName) {
        return cardPayment.bankProviderName
      }
    }
    
    // Standard method labels
    if (method === 'mobile_money') return 'M-Pesa'
    if (method === 'cash') return 'Cash'
    if (method === 'card') return 'Card'
    if (method === 'credit') return 'Credit'
    return method.charAt(0).toUpperCase() + method.slice(1)
  }

  useEffect(() => {
    fetchReports()
    fetchReportTypes()
    fetchFeatures()
    // Set default dates (last 30 days to today)
    const end = new Date()
    const start = new Date()
    start.setDate(start.getDate() - 30)
    setEndDate(end.toISOString().split('T')[0])
    setStartDate(start.toISOString().split('T')[0])
  }, [])

  async function fetchFeatures() {
    try {
      const response = await fetch('/api/tenant/config')
      if (response.ok) {
        const data = await response.json()
        setEnabledFeatures(data.features || {})
      }
    } catch (error) {
      console.error('Failed to fetch features:', error)
    }
  }

  async function fetchReportTypes() {
    try {
      const response = await fetch('/api/reports/types')
      if (response.ok) {
        const data = await response.json()
        setAvailableReportTypes(data.reportTypes || [])
        // Set default report type to first available
        if (data.reportTypes && data.reportTypes.length > 0) {
          setReportType(data.reportTypes[0].value)
        }
      }
    } catch (error) {
      console.error('Failed to fetch report types:', error)
      toast.error('Failed to load report types')
    }
  }

  async function fetchReports() {
    try {
      const response = await fetch('/api/reports')
      if (response.ok) {
        const data = await response.json()
        setReports(data.reports || [])
      }
    } catch (error) {
      console.error('Failed to fetch reports:', error)
      toast.error('Failed to load reports')
    } finally {
      setLoading(false)
    }
  }

  async function generateReport() {
    if (!startDate || !endDate) {
      toast.error('Please select date range')
      return
    }

    setGenerating(true)
    try {
      const response = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType,
          startDate,
          endDate,
        }),
      })

      if (!response.ok) {
        throw new Error('Failed to generate report')
      }

      const data = await response.json()
      toast.success('Report generated successfully')
      setSelectedReport(data.report)
      await fetchReports()
    } catch (error) {
      console.error('Error generating report:', error)
      toast.error('Failed to generate report')
    } finally {
      setGenerating(false)
    }
  }

  function downloadReport(report: Report) {
    const dataStr = JSON.stringify(report, null, 2)
    const dataBlob = new Blob([dataStr], { type: 'application/json' })
    const url = URL.createObjectURL(dataBlob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${report.reportType}-report-${new Date().toISOString()}.json`
    link.click()
    URL.revokeObjectURL(url)
    toast.success('Report downloaded')
  }

  function downloadCSV(report: Report) {
    let csv = ''
    csv += `${report.title}\n`
    csv += `Generated: ${new Date(report.generatedAt).toLocaleString()}\n`
    csv += `Date Range: ${new Date(report.dateRange.startDate).toLocaleDateString()} - ${new Date(report.dateRange.endDate).toLocaleDateString()}\n`
    csv += '\n'

    // Summary
    csv += 'SUMMARY\n'
    Object.entries(report.data.summary)
      .filter(([key]) => {
        // Filter out module-specific revenue if module not enabled
        if (key === 'barRevenue' && !enabledFeatures['bar.tabs']) return false
        if (key === 'kdsRevenue' && !enabledFeatures['kds.orders']) return false
        if (key === 'rentalRevenue' && !enabledFeatures['rentals.bookings']) return false
        return true
      })
      .forEach(([key, value]) => {
        const label = key.replace(/([A-Z])/g, ' $1').trim()
        const isMonetary = ['revenue','profit','cost','value','discount'].some(k => key.toLowerCase().includes(k))
        const formatted = typeof value === 'number'
          ? isMonetary ? `KES ${(value as number).toLocaleString()}` : (value as number).toLocaleString()
          : String(value)
        csv += `${label},${formatted}\n`
      })

    // Source breakdown if present
    const sb = (report.data as any).sourceBreakdown
    if (sb) {
      csv += '\nSOURCE BREAKDOWN\n'
      csv += 'Source,Orders,Revenue\n'
      
      // Filter sources based on enabled features
      const sources: [string, any, string][] = [
        ['POS', sb.pos, 'pos.sales'],
        ['Bar', sb.bar, 'bar.tabs'],
        ['KDS', sb.kds, 'kds.orders'],
        ['Rentals', sb.rental, 'rentals.bookings'],
      ]
      
      sources
        .filter(([_, data, feature]) => {
          // Always show POS, filter others by feature
          if (feature === 'pos.sales') return data && data.count > 0
          return data && data.count > 0 && enabledFeatures[feature]
        })
        .forEach(([label, d]) => {
          csv += `${label},${d.count},KES ${d.revenue.toLocaleString()}\n`
        })
    }

    // Detailed rows
    if (report.data.details && report.data.details.length > 0) {
      csv += '\nDETAILED SALES\n'
      csv += 'Order ID,Date,Source,Payment,Total,Discount,Status,Notes\n'
      report.data.details.forEach((row: any) => {
        const source = row.source || 'pos'
        const payment = row.paymentMethod === 'mobile_money' ? 'M-Pesa' : (row.paymentMethod || '')
        csv += [
          `"${row._id}"`,
          `"${new Date(row.createdAt).toLocaleString()}"`,
          source.toUpperCase(),
          payment,
          `KES ${(row.total || 0).toLocaleString()}`,
          `KES ${(row.discount || 0).toLocaleString()}`,
          row.status || 'completed',
          `"${(row.notes || '').replace(/"/g, '""')}"`,
        ].join(',') + '\n'
      })
    }

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${report.reportType}-report-${new Date().toISOString().split('T')[0]}.csv`
    link.click()
    URL.revokeObjectURL(url)
    toast.success('CSV downloaded')
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[calc(100vh-200px)]">
        <Card className="w-full max-w-md">
          <CardContent className="pt-6">
            <div className="text-center space-y-4">
              <div className="mx-auto w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center">
                <BarChart3 className="h-8 w-8 text-primary animate-pulse" />
              </div>
              <div>
                <h3 className="font-semibold text-lg">Loading Reports</h3>
                <p className="text-sm text-muted-foreground">Please wait...</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link href="/dashboard/reports">
          <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
            <ArrowRight className="rotate-180 h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-3xl font-bold">Data Export</h1>
          <p className="text-muted-foreground">Generate and download business reports</p>
        </div>
      </div>

      {/* End-of-Day Report Quick Access */}
      <Link href="/dashboard/reports/end-of-day">
        <div className="border border-green-200 bg-green-50/50 hover:bg-green-50 hover:border-green-300 transition-colors cursor-pointer rounded-lg p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <CalendarClock className="h-5 w-5 text-green-600" />
              <div>
                <h3 className="text-sm font-semibold text-green-900">End-of-Day Report</h3>
                <p className="text-xs text-green-700">Daily summary with payments & expenses</p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-green-600" />
          </div>
        </div>
      </Link>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Generate Report Card */}
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5" />
              Generate Report
            </CardTitle>
            <CardDescription>Create a new report</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label>Report Type</Label>
              <Select value={reportType} onValueChange={setReportType}>
                <SelectTrigger>
                  <SelectValue placeholder="Select report type" />
                </SelectTrigger>
                <SelectContent>
                  {availableReportTypes.length > 0 ? (
                    availableReportTypes.map((type) => (
                      <SelectItem key={type.value} value={type.value}>
                        {type.label}
                      </SelectItem>
                    ))
                  ) : (
                    <SelectItem value="sales" disabled>
                      Loading...
                    </SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>Start Date</Label>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label>End Date</Label>
              <Input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>

            <Button
              onClick={generateReport}
              disabled={generating || !reportType || availableReportTypes.length === 0}
              className="w-full"
            >
              {generating ? (
                <>
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                  Generating...
                </>
              ) : (
                <>
                  Generate Report
                </>
              )}
            </Button>
          </CardContent>
        </Card>

        {/* Report Display */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Report Results</CardTitle>
            <CardDescription>
              {selectedReport
                ? selectedReport.title
                : 'Generate a report to view results'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {selectedReport ? (
              <div className="space-y-6">
                {/* Summary Stats */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {Object.entries(selectedReport.data.summary)
                    .filter(([key]) => {
                      // Filter out module-specific revenue if module not enabled
                      if (key === 'barRevenue' && !enabledFeatures['bar.tabs']) return false
                      if (key === 'kdsRevenue' && !enabledFeatures['kds.orders']) return false
                      if (key === 'rentalRevenue' && !enabledFeatures['rentals.bookings']) return false
                      return true
                    })
                    .map(([key, value]) => {
                    const LABELS: Record<string, string> = {
                      totalSales: 'Total Orders', totalRevenue: 'Total Revenue', totalDiscount: 'Total Discounts',
                      averageSaleValue: 'Avg Order Value', posRevenue: 'POS Revenue', barRevenue: 'Bar Revenue',
                      kdsRevenue: 'Kitchen Revenue', rentalRevenue: 'Rental Revenue',
                      totalProducts: 'Total Products', totalStockValue: 'Stock Value (Retail)',
                      totalStockValueAtCost: 'Value At Cost', estimatedProfit: 'Estimated Profit',
                      lowStockItems: 'Low Stock Items', outOfStockItems: 'Out of Stock',
                      totalCost: 'Total Cost', totalProfit: 'Net Profit', profitMargin: 'Profit Margin',
                      totalOrders: 'Total Orders', completedOrders: 'Completed', pendingOrders: 'Pending',
                      tablesServed: 'Tables Served', avgPrepMins: 'Avg Prep (min)',
                      averageOrderValue: 'Avg Order Value',
                      totalBookings: 'Total Bookings', completedBookings: 'Completed', activeBookings: 'Active',
                      cancelledBookings: 'Cancelled', totalDeposits: 'Total Deposits',
                    }
                    const label = LABELS[key] || key.replace(/([A-Z])/g, ' $1').trim()
                    const isMonetary = ['revenue','profit','cost','value','discount','deposit'].some(k => key.toLowerCase().includes(k)) && key !== 'profitMargin'
                    const isPercentage = key === 'profitMargin'
                    const formatted = typeof value === 'number'
                      ? isMonetary ? `KES ${(value as number).toLocaleString()}` 
                        : isPercentage ? `${(value as number).toFixed(2)}%`
                        : (value as number).toLocaleString()
                      : String(value)
                    return (
                      <div key={key} className="border rounded p-3">
                        <p className="text-lg font-bold">{formatted}</p>
                        <p className="text-xs text-muted-foreground">{label}</p>
                      </div>
                    )
                  })}
                </div>

                {/* Payment method breakdown for sales reports */}
                {selectedReport.data.details && Array.isArray(selectedReport.data.details) && selectedReport.data.details.length > 0 && (
                  (() => {
                    // Calculate payment method totals dynamically
                    const paymentMethodTotals = selectedReport.data.details.reduce((acc: Record<string, number>, sale: any) => {
                      const label = payLabel(sale)
                      acc[label] = (acc[label] || 0) + (sale.total || 0)
                      return acc
                    }, {})
                    
                    return Object.keys(paymentMethodTotals).length > 0 ? (
                      <div className="border rounded p-3 bg-blue-50/50">
                        <p className="text-xs font-semibold text-gray-700 mb-2">Payment Methods</p>
                        <div className="flex flex-wrap gap-2 text-sm">
                          {Object.entries(paymentMethodTotals)
                            .sort(([, a], [, b]) => b - a)
                            .map(([method, total]) => {
                              const colorClass = 
                                method === 'Cash' ? 'text-gray-700' :
                                method === 'M-Pesa' ? 'text-blue-700' :
                                method === 'Card' ? 'text-purple-700' :
                                method === 'Credit' ? 'text-orange-700' :
                                'text-green-700'
                              
                              return (
                                <span key={method} className={colorClass}>
                                  {method}: <strong>KES {total.toLocaleString()}</strong>
                                </span>
                              )
                            })}
                        </div>
                      </div>
                    ) : null
                  })()
                )}

                {/* Source breakdown */}
                {(selectedReport.data as any).sourceBreakdown && (
                  <div>
                    <p className="text-xs font-semibold text-gray-700 mb-2">Revenue by Source</p>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                      {[
                        { key: 'pos',    label: 'POS',     color: 'text-gray-800',   feature: 'pos.sales' },
                        { key: 'bar',    label: 'Bar',     color: 'text-green-700',  feature: 'bar.tabs' },
                        { key: 'kds',    label: 'Kitchen', color: 'text-blue-700',   feature: 'kds.orders' },
                        { key: 'rental', label: 'Rentals', color: 'text-purple-700', feature: 'rentals.bookings' },
                      ]
                        .filter(({ feature }) => enabledFeatures[feature])
                        .map(({ key, label, color }) => {
                          const d = (selectedReport.data as any).sourceBreakdown[key]
                          if (!d) return null
                          return (
                            <div key={key} className="border rounded p-2">
                              <p className={`text-base font-bold ${color}`}>KES {d.revenue.toLocaleString()}</p>
                              <p className="text-xs text-muted-foreground">{label} · {d.count}</p>
                            </div>
                          )
                        })}
                    </div>
                  </div>
                )}

                {/* Actions */}
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => downloadReport(selectedReport)}
                  >
                    <Download className="mr-2 h-4 w-4" />
                    Download JSON
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => downloadCSV(selectedReport)}
                  >
                    <Download className="mr-2 h-4 w-4" />
                    Download CSV
                  </Button>
                </div>
              </div>
            ) : (
              <div className="text-center py-12 text-muted-foreground">
                <PieChart className="mx-auto h-12 w-12 mb-4 opacity-50" />
                <p>No report selected</p>
                <p className="text-sm">Generate a report to see the results here</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Reports */}
      <Card>
        <CardHeader>
          <CardTitle>Recent Reports</CardTitle>
          <CardDescription>Previously generated reports</CardDescription>
        </CardHeader>
        <CardContent>
          {reports.length > 0 ? (
            <div className="space-y-2">
              {reports.map((report) => (
                <div key={report._id} className="border rounded-lg p-3 hover:bg-accent transition-colors">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <Badge variant="outline" className="text-xs">{report.reportType}</Badge>
                        <span className="font-medium text-sm truncate">{report.title}</span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-muted-foreground">
                        <span>
                          {new Date(report.dateRange.startDate).toLocaleDateString()} - {new Date(report.dateRange.endDate).toLocaleDateString()}
                        </span>
                        <span>•</span>
                        <span>{new Date(report.generatedAt).toLocaleString()}</span>
                      </div>
                    </div>
                    <div className="flex gap-2 flex-shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setSelectedReport(report)}
                        className="h-8"
                      >
                        View
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => downloadReport(report)}
                        className="h-8 w-8 p-0"
                      >
                        <Download className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-8 text-muted-foreground">
              <FileText className="mx-auto h-12 w-12 mb-4 opacity-50" />
              <p>No reports generated yet</p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

